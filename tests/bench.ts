// SPDX-License-Identifier: MIT
// What the scene costs: time of the page's main thread and speed of the guest.
//   node tests/bench.ts /path/to/mueller-embedded-dom-image.html
import { resolve } from "node:path";
import { Browser, Guest, sleep } from "./browser.ts";

const browser = await Browser.start(process.env.FLAGS?.split(" "));
const scale = Number(process.env.SCALE ?? 1);
await browser.size(1400, 850, scale);
await browser.send("Performance.enable", { timeDomain: "threadTicks" });
// Time inside requestAnimationFrame: the drawing of the scene
await browser.send("Page.addScriptToEvaluateOnNewDocument", { source: `
	globalThis.costs = [];
	const raf = requestAnimationFrame;
	globalThis.requestAnimationFrame = (f) => raf((now) => { const t = performance.now(); f(now); const d = performance.now() - t; if (d > 0.05) costs.push(d); });` });
await browser.open(`file://${resolve(process.argv[2]!)}`);
const guest = new Guest(browser);
await guest.boot();
await sleep(6000);

const busy = async () => Object.fromEntries((await browser.send("Performance.getMetrics")).metrics.map((m: any) => [m.name, m.value]));
const LOOP = "i=0; while [ $i -lt 150000 ]; do i=$((i + 1)); done";
const results: Record<string, number[]> = {};
const cases: [string, string][] = [
	["off", "snowglobe off"],
	["default", "snowglobe on; snowglobe reset"],
	["storm", "snowglobe set snow 100 wind 90"],
	["village", "snowglobe reset; snowglobe mode scene"],
	["village, storm", "snowglobe set snow 100 wind 90"],
	["heartbeat, all LEDs", "snowglobe reset; snowglobe led all heartbeat"],
];
for (let round = 0; round < 3; round++)
	for (const [name, command] of cases) {
		await guest.run(command);
		await sleep(3000);
		// Idle: how busy is the main thread?
		await browser.eval("void (costs.length = 0)");
		const a = await busy();
		await sleep(3000);
		const b = await busy();
		const costs: number[] = (await browser.eval("costs")).sort((x: number, y: number) => x - y);
		const at = (q: number) => costs[Math.floor(costs.length * q)] ?? 0;
		// Loaded: how long does the guest take, and how many frames are left?
		await browser.eval("void (costs.length = 0)");
		const begin = performance.now();
		await guest.run(LOOP);
		const time = performance.now() - begin;
		const frames = (await browser.eval("costs.length")) / (time / 1000);
		(results[name] ??= []).push(time);
		console.log(`${name.padEnd(20)} idle: ${(((b.TaskDuration - a.TaskDuration) / 3) * 100).toFixed(1)} % busy, ${(costs.length / 3).toFixed(0)} fps, ` +
			`frame median ${at(0.5).toFixed(2)} ms, 95 % ${at(0.95).toFixed(2)} ms | busy guest: loop ${time.toFixed(0)} ms, ${frames.toFixed(0)} fps`);
		if (name.startsWith("heart")) await guest.run("snowglobe led all 255");
	}
const best = (name: string) => Math.min(...results[name]!);
for (const [name] of cases) console.log(`${name.padEnd(20)} best ${best(name).toFixed(0)} ms, ${((best(name) / best("off") - 1) * 100).toFixed(1)} % slower than off`);
await browser.stop();
