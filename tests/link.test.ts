// SPDX-License-Identifier: MIT
// The protocol, and the whole scene against a fake vsock and a fake document.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Command, COUNTS, MODES, PARAMS, commands, defaultState, parseLine } from "../page/link.ts";
import { BITS, COLUMNS, DIGITS, ROWS, layoutBoard } from "../page/board-layout.ts";
import { dots, wrap } from "../page/dots.ts";
import { encodeNumber } from "../page/segments.ts";
import { type FakeConnection, fakeConnection, fakePage, settle } from "./fakes.ts";

test("the table of parameters is the driver's", () => {
	const source = readFileSync(join(import.meta.dirname, "../driver/snowglobe.c"), "utf8");
	const driver = [...source.matchAll(/= PARAM\((\w+),\s*(-?\d+),\s*(-?\d+),\s*(-?\d+)\)/g)].map((m) => [m[1], [Number(m[2]), Number(m[3]), Number(m[4])]]);
	assert.deepEqual(Object.fromEntries(driver), PARAMS);
	const names = (table: string) => [...new RegExp(`snowglobe_${table}\\[\\w+\\] = \\{([^}]*)\\}`).exec(source)![1]!.matchAll(/"(\w+)"/g)].map((m) => m[1]);
	assert.deepEqual(names("modes"), MODES);
	assert.deepEqual(names("counts"), COUNTS);
	assert.match(source, /WRITE_ONCE\(g->mode, MODE_RAW\);/);
	assert.equal(defaultState().mode, "raw");
	assert.equal(defaultState().message, /default_message\[\] = "(.*)"/.exec(source)![1]);
});

test("valid lines", () => {
	assert.deepEqual(parseLine("snowglobe 1"), { type: "hello" });
	assert.deepEqual(parseLine("set wind -100"), { type: "set", name: "wind", value: -100 });
	assert.deepEqual(parseLine("led amber 255"), { type: "led", index: 3, value: 255 });
	assert.deepEqual(parseLine("set mode raw"), { type: "mode", mode: "raw" });
	assert.deepEqual(parseLine("set mode scene"), { type: "mode", mode: "scene" });
	assert.deepEqual(parseLine("count shakes 4294967295"), { type: "count", name: "shakes", value: 4294967295 });
	assert.deepEqual(parseLine("shake 1"), { type: "shake", strength: 1 });
	assert.deepEqual(parseLine("set message "), { type: "message", text: "" });
	assert.deepEqual(parseLine("set message a  b <b>"), { type: "message", text: "a  b <b>" });
});

test("anything else is ignored", () => {
	for (const line of [
		"", "set", "set snow", "set snow ", "set snow 101", "set snow -1", "set snow 1e1", "set snow 0x10", "set snow 1 2", "set snow  1",
		"set __proto__ 1", "set constructor 1", "set nothing 1", "led pink 1", "led red 256", "shake 0", "shake 101", "shake 5 5", "snowglobe 2", "START",
		"set mode", "set mode ", "set mode RAW", "set mode [raw] scene", "set mode raw scene", "count shakes", "count shakes -1", "count shakes 4294967296", "count pink 1", "count",
	]) assert.equal(parseLine(line), undefined, line);
});

test("the message loses control characters and what is too long", () => {
	assert.deepEqual(parseLine("set message a\u0007b\u202ec"), { type: "message", text: "abc" });
	const long = parseLine(`set message ${"🎄".repeat(100)}`);
	assert.equal(long?.type === "message" && [...long.text].length, 60);
});

test("lines arrive in pieces of any size", async () => {
	const bytes = new TextEncoder().encode("snowglobe 1\nset message Grüezi ❄\nnonsense\nset snow 7\nstart\nset wind 3");
	for (const size of [1, 2, 3, 7, 1000]) {
		const got: Command[] = [];
		const stream = new ReadableStream<Uint8Array>({
			start(c) {
				for (let i = 0; i < bytes.length; i += size) c.enqueue(bytes.slice(i, i + size));
				c.close();
			},
		});
		for await (const c of commands(stream)) got.push(c);
		assert.deepEqual(got, [
			{ type: "hello" }, { type: "message", text: "Grüezi ❄" }, { type: "set", name: "snow", value: 7 }, { type: "start" },
		]);
	}
});

test("an endless line takes no memory and does no harm", async () => {
	const stream = new ReadableStream<Uint8Array>({
		start(c) {
			c.enqueue(new TextEncoder().encode("snowglobe 1\nset message "));
			for (let i = 0; i < 100; i++) c.enqueue(new Uint8Array(65536).fill(65));
			c.enqueue(new TextEncoder().encode("\nset snow 5\n"));
			c.close();
		},
	});
	const got: Command[] = [];
	for await (const c of commands(stream)) got.push(c);
	assert.deepEqual(got, [{ type: "hello" }, { type: "set", name: "snow", value: 5 }]);
});

test("another protocol is refused", async () => {
	const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode("snowglobe 9\n")); } });
	await assert.rejects(async () => { for await (const _ of commands(stream)); }, /another protocol/);
});

const STATE = `snowglobe 1\n${Object.entries(PARAMS).map(([k, v]) => `set ${k} ${v[2]}\n`).join("")}count shakes 3\nset message Hi\n`;
const RAW = `${STATE}set mode raw\nstart\n`;
const SCENE = `${STATE}set mode scene\nstart\n`;

for (const [name, state] of [["board", RAW], ["village", SCENE]] as const) test(`the ${name} appears, runs, and goes with the connection`, async () => {
	const page = await fakePage();
	const conn = fakeConnection();
	page.connect(conn);
	await settle();
	assert.equal(page.background.children.length, 1);
	assert.equal(page.frames(5), 0, "nothing is drawn before the first complete state");
	await conn.send(state);
	assert.ok(page.frames(100) > 0);
	// Through all extreme values
	for (const [name, [min, max]] of Object.entries(PARAMS))
		for (const value of [min, max]) {
			await conn.send(`set ${name} ${value}\n`);
			page.frames(40);
		}
	await conn.send(`set message ${"W".repeat(60)}\nled red 0\nshake 100\ncount clicks 4294967295\n`);
	page.frames(200);
	assert.deepEqual(page.warnings, []);

	conn.end();
	await settle();
	page.frames(1);
	assert.equal(page.frames(10), 0, "no more work");
	page.timers();
	assert.equal(page.background.children.length, 0);
	assert.equal(conn.closed, true);
});

test("the mode can change at any time, also twice at once", async () => {
	const page = await fakePage();
	const conn = fakeConnection();
	page.connect(conn);
	await conn.send(`${STATE}set mode scene\nset mode raw\nstart\n`);
	page.frames(5);
	const views = () => page.background.children[0]!.children[0]!.children.length;
	assert.equal(views(), 1);
	await conn.send("set mode scene\nset mode raw\nset mode scene\n");
	assert.ok(page.frames(20) > 0);
	assert.equal(views(), 1);
	assert.deepEqual(page.warnings, []);
});

const PANES = [[700, 850], [900, 700], [390, 500], [390, 800], [320, 1200], [1600, 300], [2560, 1440], [60, 40]] as const;

test("every file of the driver has one part on the board", () => {
	const parts = [...DIGITS, ...BITS].map((p) => p.name);
	const files = [...Object.keys(PARAMS), ...COUNTS, "enable", "connected", "mode", "globe0:red:tree", "globe0:green:tree", "globe0:blue:tree", "globe0:amber:tree"];
	assert.deepEqual(parts.toSorted(), files.toSorted());
	// Integers have room for their longest value
	for (const d of DIGITS) if (d.name in PARAMS)
		for (const value of PARAMS[d.name as keyof typeof PARAMS]) assert.ok(String(value).length <= d.digits, d.name);
});

test("the parts lie on the board and not on each other, the print is legible", () => {
	for (const [w, h] of PANES) for (const side of ["left", "top"] as const) {
		const l = layoutBoard(w, h, side);
		assert.ok(l.w * l.scale <= w + 0.01 && l.h * l.scale <= h + 0.01, `${w}x${h}: fits`);
		if (w >= 370 && h >= 430) assert.ok(l.name * l.scale >= 9.5, `${w}x${h}: ${l.name * l.scale}`);
		const cells = [...l.digits.map((c) => ({ ...c, h: l.cell.digit })), ...[...l.bits, l.button].map((c) => ({ ...c, h: l.cell.bit }))];
		for (const [i, a] of cells.entries()) {
			assert.ok(a.x - l.cell.w / 2 >= 0 && a.x + l.cell.w / 2 <= l.w + 0.01 && a.y >= l.lcd.y + l.lcd.h && a.y + a.h <= l.h, `${w}x${h}: cell ${i}`);
			for (const b of cells.slice(i + 1)) assert.ok(Math.abs(a.x - b.x) >= l.cell.w - 0.01 || Math.abs(a.y - b.y) >= Math.min(a.h, b.h) - 0.01, `${w}x${h}: cell ${i}`);
		}
	}
});

test("the switch asks, and moves when the driver answers", async () => {
	const page = await fakePage();
	const conn = fakeConnection();
	page.connect(conn);
	await conn.send(RAW);
	const button = page.background.children[0]!.children[1]!;
	const at = () => button.attributes["aria-checked"];
	assert.equal(at(), "false");
	button.fire("click");
	await settle();
	assert.equal(at(), "false");
	assert.ok(conn.received.includes("mode scene\n"));
	await conn.send("set mode scene\n");
	assert.equal(at(), "true");
	button.fire("click");
	await settle();
	assert.ok(conn.received.endsWith("mode raw\n"));
});

test("7-segment digits", () => {
	assert.deepEqual(encodeNumber(-8, 4), [0, 0, 64, 127]);
	assert.deepEqual(encodeNumber(12345, 4), encodeNumber(2345, 4), "a counter rolls over");
	assert.equal(new Set("0123456789".split("").map((c) => encodeNumber(Number(c), 1)[0])).size, 10);
});

test("the message on the dot matrix", () => {
	const lines = (text: string) => wrap(text, COLUMNS, ROWS).map((l) => l.join(""));
	assert.deepEqual(lines("Merry Christmas"), ["Merry Christmas"]);
	assert.deepEqual(lines("Frohe Weihnachten und ein gutes neues Jahr ihr Lieben!"), ["Frohe Weihnachten", "und ein gutes neues", "Jahr ihr Lieben!"]);
	assert.equal(lines("W".repeat(60)).join(""), "W".repeat(60), "the longest message fits");
	assert.equal(lines("a ".repeat(30)).join("").replaceAll(" ", ""), "a".repeat(30));
	const all = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i));
	assert.equal(new Set(all.map((c) => dots(c).join())).size, 95, "every character looks different");
	for (const c of [...all, ..."äöüÄÖÜßéèç°🎄漢"]) assert.ok(dots(c).length === 5 && dots(c).every((column) => column >= 0 && column < 128), c);
	assert.notDeepEqual(dots("ä"), dots("a"));
	assert.deepEqual(dots("é"), dots("e"));
});

test("the board is drawn only when something changes", async () => {
	const page = await fakePage();
	const conn = fakeConnection();
	page.connect(conn);
	await conn.send(RAW);
	page.frames(10);
	await sleep(200); // the LEDs of the link go out
	page.frames(10);
	assert.equal(page.frames(10), 0);
	await conn.send("set wind 5\n");
	assert.ok(page.frames(10) > 0);
	await sleep(200); // the LEDs of the link go out
	page.frames(10);
	assert.equal(page.frames(10), 0);
});

test("a second connection takes the place of the first", async () => {
	const page = await fakePage();
	const a: FakeConnection = fakeConnection(), b = fakeConnection();
	page.connect(a);
	await a.send(RAW);
	page.connect(b);
	await b.send(SCENE);
	assert.equal(page.background.children.length, 1);
	a.end();
	await settle();
	page.timers();
	assert.equal(page.background.children.length, 1);
	assert.ok(page.frames(5) > 0);
});

test("a hidden page draws nothing", async () => {
	const page = await fakePage();
	const conn = fakeConnection();
	page.connect(conn);
	await conn.send(RAW);
	page.frames(5);
	page.hide(true);
	page.frames(2);
	assert.equal(page.frames(10), 0);
	page.hide(false);
	assert.ok(page.frames(10) > 0);
});

test("with reduced motion the scene stands still until something changes", async () => {
	const page = await fakePage({ reducedMotion: true });
	const conn = fakeConnection();
	page.connect(conn);
	await conn.send(SCENE);
	page.frames(10);
	assert.equal(page.frames(10), 0);
	await conn.send("set time_of_day 720\n");
	assert.ok(page.frames(10) > 0);
	assert.equal(page.frames(10), 0);
});

test("an emptied page ends the scene and the connection", async () => {
	const page = await fakePage();
	const conn = fakeConnection();
	page.connect(conn);
	await conn.send(RAW);
	page.frames(5);
	page.background.replaceChildren();
	page.ticks();
	page.frames(2);
	assert.equal(page.frames(10), 0);
	assert.equal(conn.closed, true);
});
