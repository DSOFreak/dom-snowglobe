// SPDX-License-Identifier: MIT
// The protocol, and the whole scene against a fake vsock and a fake document.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Command, PARAMS, commands, defaultState, parseLine } from "../page/link.ts";
import { type FakeConnection, fakeConnection, fakePage, settle } from "./fakes.ts";

test("the table of parameters is the driver's", () => {
	const source = readFileSync(join(import.meta.dirname, "../driver/snowglobe.c"), "utf8");
	const driver = [...source.matchAll(/= PARAM\((\w+),\s*(-?\d+),\s*(-?\d+),\s*(-?\d+)\)/g)].map((m) => [m[1], [Number(m[2]), Number(m[3]), Number(m[4])]]);
	assert.deepEqual(Object.fromEntries(driver), PARAMS);
	assert.equal(defaultState().message, /default_message\[\] = "(.*)"/.exec(source)![1]);
});

test("valid lines", () => {
	assert.deepEqual(parseLine("snowglobe 1"), { type: "hello" });
	assert.deepEqual(parseLine("set wind -100"), { type: "set", name: "wind", value: -100 });
	assert.deepEqual(parseLine("led amber 255"), { type: "led", index: 3, value: 255 });
	assert.deepEqual(parseLine("shake 1"), { type: "shake", strength: 1 });
	assert.deepEqual(parseLine("set message "), { type: "message", text: "" });
	assert.deepEqual(parseLine("set message a  b <b>"), { type: "message", text: "a  b <b>" });
});

test("anything else is ignored", () => {
	for (const line of [
		"", "set", "set snow", "set snow ", "set snow 101", "set snow -1", "set snow 1e1", "set snow 0x10", "set snow 1 2", "set snow  1",
		"set __proto__ 1", "set constructor 1", "set nothing 1", "led pink 1", "led red 256", "shake 0", "shake 101", "shake 5 5", "snowglobe 2", "START",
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

const STATE = `snowglobe 1\n${Object.entries(PARAMS).map(([k, v]) => `set ${k} ${v[2]}\n`).join("")}set message Hi\nstart\n`;

test("the scene appears, runs, and goes with the connection", async () => {
	const page = await fakePage();
	const conn = fakeConnection();
	page.connect(conn);
	await settle();
	assert.equal(page.background.children.length, 1);
	assert.equal(page.frames(5), 0, "nothing is drawn before the first complete state");
	await conn.send(STATE);
	assert.ok(page.frames(100) > 0);
	// Through all extreme values
	for (const [name, [min, max]] of Object.entries(PARAMS))
		for (const value of [min, max]) {
			await conn.send(`set ${name} ${value}\n`);
			page.frames(40);
		}
	await conn.send(`set message ${"W".repeat(60)}\nled red 0\nshake 100\n`);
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

test("a second connection takes the place of the first", async () => {
	const page = await fakePage();
	const a: FakeConnection = fakeConnection(), b = fakeConnection();
	page.connect(a);
	await a.send(STATE);
	page.connect(b);
	await b.send(STATE);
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
	await conn.send(STATE);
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
	await conn.send(STATE);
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
	await conn.send(STATE);
	page.frames(5);
	page.background.replaceChildren();
	page.frames(2);
	assert.equal(page.frames(10), 0);
	assert.equal(conn.closed, true);
});
