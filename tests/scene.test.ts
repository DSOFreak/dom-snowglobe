// SPDX-License-Identifier: MIT
// The scene in Chromium with a fake driver (build/preview.html, whose content
// security policy forbids eval and every request). SHOTS=DIR keeps pictures.
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Browser, sleep } from "./browser.ts";

const url = `file://${join(import.meta.dirname, "../build/preview.html")}#controls=0`;
/** With the terminal beside it, as on a wide page: 60 px. */
const board = `${url}&terminal=60`;
const village = `${url}&mode=scene`;
let browser: Browser;
const shot = async (name: string) => process.env.SHOTS && browser.screenshot(join(process.env.SHOTS, `${name}.png`));
const log = () => browser.eval("preview.log.splice(0).filter((l) => !l.startsWith('fps'))");
const send = (line: string) => browser.eval(`preview.send(${JSON.stringify(line)})`);
/** Brightness of the picture, 0..255, in a part of the pane given in per cent. */
async function light(x0: number, y0: number, x1: number, y1: number): Promise<number> {
	return browser.eval(`(() => {
		const all = [...document.querySelectorAll("#background canvas")];
		const canvas = all.slice(0, 2).find((c) => c.style.zIndex === "1");
		const w = canvas.width, h = canvas.height;
		const x = w * ${x0 / 100}, y = h * ${y0 / 100};
		const { data } = canvas.getContext("2d").getImageData(x, y, w * ${(x1 - x0) / 100}, h * ${(y1 - y0) / 100});
		let sum = 0;
		for (let i = 0; i < data.length; i += 4) sum += data[i] + data[i + 1] + data[i + 2];
		return sum / (data.length / 4) / 3;
	})()`);
}

before(async () => {
	browser = await Browser.start();
	await browser.size(700, 850);
	await browser.open(village);
	await sleep(1500);
});
after(() => browser?.stop());

test("a parameter changes the picture, smoothly", async () => {
	const night = await light(0, 0, 100, 30);
	await send("set time_of_day 720");
	await sleep(800);
	const between = await light(0, 0, 100, 30);
	await sleep(4000);
	const day = await light(0, 0, 100, 30);
	assert.ok(night < 60 && day > 130, `${night} ${day}`);
	assert.ok(between > night + 5 && between < day - 5, `${night} ${between} ${day}`);
	await send("set snow_cover 0");
	await sleep(4000);
	assert.ok(await light(0, 90, 100, 100) < 130, "no snow on the ground");
	await send("set snow_cover 70");
	await send("set time_of_day 1260");
	await sleep(4000);
	await log();
});

test("a click is a click and a small shake", async () => {
	await browser.mouse("mousePressed", 350, 425);
	await browser.mouse("mouseReleased", 350, 425);
	await sleep(100);
	assert.deepEqual(await log(), ["click 500 500", "shake 30"]);
	await browser.mouse("mousePressed", 0, 0);
	await browser.mouse("mouseReleased", 0, 0);
	await sleep(500);
	assert.equal((await log())[0], "click 0 0");
});

test("to and fro shakes, but not more than three times a second", async () => {
	await browser.mouse("mousePressed", 350, 300);
	for (let i = 0; i < 25; i++) {
		await browser.mouse("mouseMoved", i % 2 ? 230 : 470, 300 + i);
		await sleep(40);
	}
	await shot("shake-drag");
	await browser.mouse("mouseReleased", 350, 300);
	await sleep(100);
	const lines: string[] = await log();
	assert.ok(lines.length >= 2 && lines.length <= 5, lines.join());
	for (const line of lines) assert.match(line, /^shake ([1-9]\d?|100)$/);
	await sleep(600);
	assert.equal(await browser.eval(`document.querySelector("#background > * > *").style.transform`), "none");
});

test("a slow move is no shake", async () => {
	await browser.mouse("mousePressed", 350, 300);
	for (let i = 0; i < 10; i++) {
		await browser.mouse("mouseMoved", 350 + i * 3, 300);
		await sleep(40);
	}
	await browser.mouse("mouseReleased", 377, 300);
	assert.deepEqual(await log(), []);
});

test("a shake from Linux is not reported back", async () => {
	await send("shake 100");
	await sleep(350);
	await shot("shake");
	assert.deepEqual(await log(), []);
});

test("garbage on the link changes nothing", async () => {
	for (const line of ["", "set", "set snow 1000", "set wind NaN", "led red -1", "shake 0", "x".repeat(100000), "\0\u0001", "set message <img src=x onerror=alert(1)>"]) await send(line);
	await sleep(500);
	assert.equal(await browser.eval("document.querySelectorAll('#background img').length"), 0);
});

test("every size, up to three pixels per point", async () => {
	for (const [w, h, scale] of [[390, 400, 3], [80, 60, 1], [1600, 300, 1], [320, 1200, 2], [2560, 1440, 2], [700, 850, 1]] as const) {
		await browser.size(w, h, scale);
		await sleep(700);
		const sizes: number[][] = await browser.eval("[...document.querySelectorAll('#background canvas')].map((c) => [c.width, c.height])");
		for (const [cw, ch] of sizes) assert.ok(cw! > 0 && cw! * ch! <= 3.7e6, `${w}x${h}: ${cw}x${ch}`);
		const [cw, ch] = sizes[3]!;
		assert.ok(Math.abs(cw! / ch! - (w + 52) / (h + 52)) < 0.02, "the snow is not distorted");
		await shot(`size-${w}x${h}@${scale}`);
	}
});

test("dragging the splitter: many sizes in a row", async () => {
	for (let w = 700; w > 300; w -= 20) {
		await browser.size(w, 850);
		await sleep(16);
	}
	await sleep(500);
	assert.equal(await browser.eval("document.querySelectorAll('#background canvas')[3].width"), 320 + 52);
	await browser.size(700, 850);
});

test("off, and on again before it has disappeared", async () => {
	await browser.eval("preview.close()");
	await sleep(200);
	await browser.eval("preview.connect()");
	await sleep(300);
	await browser.eval("preview.close()");
	await sleep(1200);
	assert.equal(await browser.eval("document.querySelector('#background').childElementCount"), 0);
	await browser.eval("preview.connect()");
	await sleep(1500);
	assert.equal(await browser.eval("document.querySelector('#background').childElementCount"), 1);
});

test("with reduced motion nothing moves, but changes show", async () => {
	await browser.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
	await browser.open(village);
	await sleep(800);
	const picture = () => browser.eval("[...document.querySelectorAll('#background canvas')].map((c) => c.toDataURL()).join()");
	const a = await picture();
	await sleep(500);
	assert.ok((await picture()) === a);
	await shot("reduced-motion");
	await send("set time_of_day 720");
	await sleep(300);
	assert.ok((await picture()) !== a);
	assert.ok(await light(0, 0, 100, 30) > 130);
	await browser.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
});

test("the board: every value changes what it shows, and nothing else does", async () => {
	await browser.size(760, 850);
	// Only what the test sends shall change a display
	await browser.open(`${board}&count=0`);
	await sleep(2500);
	const lit = () => browser.eval("document.querySelectorAll('#background canvas')[1].toDataURL()");
	const still = await lit();
	await sleep(1000);
	assert.ok((await lit()) === still, "nothing moves");
	for (const line of [
		"set snow 90", "set wind -55", "set flake_size 9", "set speed 250", "set time_of_day 600", "set lights 40", "set twinkle 1", "set star 10",
		"set windows 0", "set snow_cover 10", "set smoke 100", "set aurora 10", "set santa 0", "set message Hoi",
		"led red 0", "led green 100", "led blue 0", "led amber 0", "count shakes 12", "count clicks 7", "count fps 11",
	]) {
		const before = await lit();
		await send(line);
		// Longer than the LED of the link is lit
		await sleep(400);
		assert.ok((await lit()) !== before, line);
	}
	await shot("board-changed");
});

test("the board: only its button shakes", async () => {
	await browser.open(board);
	await sleep(1500);
	await log();
	await browser.mouse("mousePressed", 410, 425);
	await browser.mouse("mouseReleased", 410, 425);
	await sleep(100);
	assert.deepEqual(await log(), ["click 500 500"]);
	// To and fro, as one shakes the village
	await browser.mouse("mousePressed", 350, 300);
	for (let i = 0; i < 10; i++) {
		await browser.mouse("mouseMoved", i % 2 ? 230 : 470, 300);
		await sleep(40);
	}
	await browser.mouse("mouseReleased", 350, 300);
	assert.deepEqual(await log(), []);
	await browser.mouse("mouseMoved", 648, 615);
	assert.equal(await browser.eval("document.querySelector('#background > *').style.cursor"), "pointer");
	await browser.mouse("mousePressed", 648, 615);
	await sleep(100);
	await shot("board-pressed");
	await browser.mouse("mouseReleased", 648, 615);
	await sleep(100);
	assert.deepEqual(await log(), ["click 840 724", "shake 60"]);
});

test("the LEDs of the link flash with each line and go out", async () => {
	await browser.open(`${board}&count=0`);
	await sleep(3600); // after the first report of the frame rate
	const lit = () => browser.eval("document.querySelectorAll('#background canvas')[1].toDataURL()");
	const dark = await lit();
	await send("count shakes 0"); // no news, but a line
	await sleep(50);
	assert.ok((await lit()) !== dark);
	await sleep(400);
	assert.ok((await lit()) === dark);
});

test("the switch beside the board changes the mode, by way of the driver", async () => {
	const toggle = "document.querySelector('#background [role=switch]')";
	await log();
	for (const [mode, checked] of [["scene", "true"], ["raw", "false"]]) {
		const { x, y, width, height } = await browser.eval(`(({ x, y, width, height }) => ({ x, y, width, height }))(${toggle}.getBoundingClientRect())`);
		await browser.mouse("mousePressed", x + width / 2, y + height / 2);
		await browser.mouse("mouseReleased", x + width / 2, y + height / 2);
		await sleep(1300);
		assert.deepEqual(await log(), [`mode ${mode}`], "and it is neither a click nor a shake");
		assert.equal(await browser.eval(`${toggle}.getAttribute("aria-checked")`), checked);
		await shot(`switch-${mode}`);
	}
});

test("the address on the board is a link", async () => {
	const link = await browser.eval("(({ href, target, rel }) => ({ href, target, rel }))(document.querySelector('#background a'))");
	assert.deepEqual(link, { href: "https://mueller-embedded.ch/", target: "_blank", rel: "noopener" });
});

test("from one mode to the other and back", async () => {
	const canvases = () => browser.eval("document.querySelectorAll('#background canvas').length");
	await send("set mode scene");
	await sleep(450);
	assert.equal(await canvases(), 6, "both while one fades in");
	await shot("between");
	await sleep(1000);
	assert.equal(await canvases(), 4);
	for (let i = 0; i < 6; i++) {
		await send(`set mode ${i % 2 ? "scene" : "raw"}`);
		await sleep(60);
	}
	await send("set mode raw");
	await sleep(1500);
	assert.equal(await canvases(), 2);
});

test("the board in every size", async () => {
	for (const [w, h, scale] of [[900, 700, 1], [390, 500, 3], [390, 800, 2], [80, 60, 1], [1600, 300, 1], [320, 1200, 2], [2560, 1440, 2], [700, 850, 1]] as const) {
		await browser.size(w, h, scale);
		await sleep(900);
		for (const [cw, ch] of await browser.eval("[...document.querySelectorAll('#background canvas')].map((c) => [c.width, c.height])"))
			assert.ok(cw > 0 && cw * ch <= 3.7e6, `${w}x${h}: ${cw}x${ch}`);
		await shot(`board-${w}x${h}@${scale}`);
	}
});

test("no errors, nothing loaded, nothing against the policy", async () => {
	assert.deepEqual(browser.console.filter((l) => !l.startsWith("log:")), []);
	assert.equal(await browser.eval("performance.getEntriesByType('resource').length"), 0);
});
