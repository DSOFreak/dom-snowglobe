// SPDX-License-Identifier: MIT
// The protocol, and the whole scene against a fake vsock and a fake document.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Command, COUNTS, MODES, PARAMS, commands, defaultState, parseLine } from "../page/link.ts";
import { layoutBoard } from "../page/board-layout.ts";
import { Router } from "../page/router.ts";
import { encode, encodeNumber } from "../page/segments.ts";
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

test("the board shows every parameter and has its name printed on it", () => {
	for (const [w, h] of [[700, 850], [900, 700], [390, 500], [390, 800], [320, 1200], [1600, 300], [2560, 1440], [60, 40]] as const) {
		const l = layoutBoard(w + 52, h + 52, 0.602);
		const print = l.labels.map((t) => t.text).join(" ");
		if (w >= 390) for (const name of [...Object.keys(PARAMS), ...COUNTS, "message", "mode", "shake", "enable", "connected", "red", "green", "blue", "amber"])
			assert.ok(print.split(/\s+/).includes(name), `${w}x${h}: ${name}`);
		assert.equal(l.displays.length, 9);
		for (const t of l.labels) if (t.bold) assert.ok(t.size >= 10, "legible");
	}
});

test("print stays on the board, displays do not overlap", () => {
	for (const [w, h] of [[700, 850], [900, 700], [390, 500], [390, 800], [1200, 700], [560, 640], [2560, 1440]] as const) {
		const l = layoutBoard(w + 52, h + 52, 0.602);
		for (const t of l.labels) {
			const width = t.text.length * 0.602 * t.size;
			const x = t.align === "left" ? t.x : t.align === "right" ? t.x - width : t.x - width / 2;
			assert.ok(x >= l.board.x && x + width <= l.board.x + l.board.w && t.y > l.board.y && t.y < l.board.y + l.board.h, `${w}x${h}: ${t.text}`);
		}
		for (const [i, { body: a }] of l.displays.entries()) for (const { body: b } of l.displays.slice(i + 1))
			assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${w}x${h}`);
	}
});

test("traces of one layer never cross", () => {
	const router = new Router(0, 0, 300, 300, 5);
	const random = [...Array(60)].map((_, i) => ((i * 7919) % 59) * 5);
	router.connect(Array.from({ length: 15 }, (_, i) => ({ a: [random[4 * i]!, random[4 * i + 1]!], b: [random[4 * i + 2]!, random[4 * i + 3]!] })));
	const { traces } = router.routes;
	assert.ok(traces.length > 5);
	const segments = traces.flatMap((t, net) => t.points.slice(1).map((b, i) => ({ net, layer: t.layer, a: t.points[i]!, b })));
	const side = (p: number[], q: number[], s: number[]) => Math.sign((q[0]! - p[0]!) * (s[1]! - p[1]!) - (q[1]! - p[1]!) * (s[0]! - p[0]!));
	for (const s of segments) {
		const dx = Math.abs(s.a[0] - s.b[0]), dy = Math.abs(s.a[1] - s.b[1]);
		assert.ok(dx === 0 || dy === 0 || dx === dy, "45 degrees");
		for (const t of segments) if (t.net !== s.net && t.layer === s.layer)
			assert.ok(!(side(s.a, s.b, t.a) * side(s.a, s.b, t.b) < 0 && side(t.a, t.b, s.a) * side(t.a, t.b, s.b) < 0), "crossing");
	}
});

test("7-segment digits", () => {
	assert.deepEqual(encodeNumber(-40, 4), [0, ...encode("-40")]);
	assert.deepEqual(encodeNumber(12345, 4), encode("2345"), "a counter rolls over");
	assert.deepEqual(encode("8"), [127]);
	assert.deepEqual(encode("8."), [255]);
	assert.deepEqual(encode("Zürich"), encode("ZURICH"));
	assert.deepEqual(encode("🎄"), [0]);
	for (const c of "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789") assert.notEqual(encode(c)[0], 0, c);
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
	await conn.send(RAW);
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
	page.frames(2);
	assert.equal(page.frames(10), 0);
	assert.equal(conn.closed, true);
});
