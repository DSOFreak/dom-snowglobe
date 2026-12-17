// SPDX-License-Identifier: MIT
// The command line tool and the init script against a directory that looks like
// sysfs. With BUSYBOX=/path/to/busybox they run in its shell.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { PARAMS } from "../page/link.ts";

const dir = mkdtempSync(join(tmpdir(), "snowglobe-tool-"));
const globe = join(dir, "globe0");
const leds = join(dir, "leds-globe0");
after(() => rmSync(dir, { recursive: true }));

const read = (name: string) => readFileSync(join(globe, name), "utf8").trim();
const shell = process.env.BUSYBOX ? [process.env.BUSYBOX, "ash"] : ["sh"];
function run(...args: string[]) {
	const r = spawnSync(shell[0]!, [...shell.slice(1), join(import.meta.dirname, "../tools/snowglobe"), ...args], {
		encoding: "utf8", env: { ...process.env, SNOWGLOBE: globe, SNOWGLOBE_LEDS: leds }, timeout: 10000,
	});
	return { status: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
}

beforeEach(() => {
	rmSync(globe, { recursive: true, force: true });
	mkdirSync(globe);
	for (const [name, v] of Object.entries(PARAMS)) writeFileSync(join(globe, name), `${v[2]}\n`);
	for (const [name, v] of Object.entries({ enable: 0, connected: 1, shakes: 3, clicks: 2, fps: 30, message: "Hello  you", shake: "", reset: "" }))
		writeFileSync(join(globe, name), `${v}\n`);
	for (const colour of ["red", "green", "blue", "amber"]) {
		mkdirSync(`${leds}:${colour}:tree`, { recursive: true });
		writeFileSync(`${leds}:${colour}:tree/trigger`, "[none] timer heartbeat\n");
		writeFileSync(`${leds}:${colour}:tree/brightness`, "255\n");
	}
});

test("on, off, reset, shake", () => {
	assert.equal(run("on").status, 0);
	assert.equal(read("enable"), "1");
	run("off");
	assert.equal(read("enable"), "0");
	run("reset");
	assert.equal(read("reset"), "1");
	run("shake");
	assert.equal(read("shake"), "60");
	run("shake", "99");
	assert.equal(read("shake"), "99");
});

test("status shows every parameter", () => {
	const { out } = run();
	for (const name of [...Object.keys(PARAMS), "message", "shakes", "connected"]) assert.match(out, new RegExp(`^${name} `, "m"));
	assert.match(out, /^time_of_day +1260 \(21:00\)$/m);
	assert.match(out, /^message +Hello {2}you$/m);
	assert.equal(run("status").out, out);
});

test("set and get", () => {
	assert.equal(run("set", "wind", "-40", "snow", "80").status, 0);
	assert.equal(read("wind"), "-40");
	assert.equal(run("get", "snow").out, "80");
	for (const [time, minutes] of [["17:30", 1050], ["08:09", 489], ["8:09", 489], ["00:00", 0], ["0:05", 5], ["600", 600]] as const) {
		assert.equal(run("set", "time_of_day", time).err, "");
		assert.equal(read("time_of_day"), String(minutes), time);
	}
	run("set", "time_of_day", "now");
	assert.match(read("time_of_day"), /^\d+$/);
	run("message", "Two", "words $HOME");
	assert.equal(read("message"), "Two words $HOME");
});

test("errors", () => {
	for (const args of [["set", "nonsense", "1"], ["set", "wind"], ["set"], ["set", "../enable", "1"], ["set", "enable", "1"], ["get"], ["get", "nothing"], ["led", "pink", "1"], ["led", "red"], ["led", "red", "nonsense"], ["fly"]]) {
		const r = run(...args);
		assert.notEqual(r.status, 0, args.join(" "));
		assert.notEqual(r.err, "", args.join(" "));
	}
	if (process.getuid!() !== 0) {
		chmodSync(join(globe, "wind"), 0o444);
		assert.equal(run("set", "wind", "5").err, "snowglobe: '5' is not a value for wind");
	}
	assert.equal(spawnSync("sh", [join(import.meta.dirname, "../tools/snowglobe"), "on"], { env: { ...process.env, SNOWGLOBE: "/nowhere" } }).status, 1);
});

test("led", () => {
	const led = (c: string, f: string) => readFileSync(`${leds}:${c}:tree/${f}`, "utf8").trim();
	run("led", "red", "12");
	assert.equal(led("red", "brightness"), "12");
	assert.equal(run("led", "all", "0").status, 0);
	assert.equal(led("amber", "brightness"), "0");
	writeFileSync(`${leds}:blue:tree/trigger`, "[none] timer heartbeat\n");
	assert.equal(run("led", "blue", "heartbeat").status, 0);
	assert.equal(led("blue", "trigger"), "heartbeat");
});

test("help", () => assert.match(run("help").out, /^Usage/));

test("the init script has an LSB header and does nothing without the driver", () => {
	const file = join(import.meta.dirname, "../tools/snowglobe.init");
	assert.match(readFileSync(file, "utf8"), /### BEGIN INIT INFO\n(#.*\n)+### END INIT INFO/);
	for (const action of ["start", "stop"]) assert.equal(spawnSync(shell[0]!, [...shell.slice(1), file, action]).status, 0);
});
