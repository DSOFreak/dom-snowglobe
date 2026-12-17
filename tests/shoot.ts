// SPDX-License-Identifier: MIT
// Pictures of the preview: node tests/shoot.ts PREVIEW OUTDIR [NAME...]
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Browser, sleep } from "./browser.ts";

const [preview, out, ...only] = process.argv.slice(2);
const shots: Record<string, [w: number, h: number, options: string, wait?: number, scale?: number]> = {
	raw: [700, 850, "mode=raw"],
	rawwide: [900, 700, "mode=raw"],
	rawsmall: [390, 500, "mode=raw"],
	rawtall: [390, 800, "mode=raw"],
	rawstorm: [700, 850, "mode=raw&snow=100&wind=90&flake_size=6&snow_cover=100"],
	raw2x: [700, 850, "mode=raw", 3000, 2],
	rawday: [700, 850, "mode=raw&time_of_day=720&snow=25&wind=-40&santa=0&red=0&blue=60"],
	rawoff: [700, 850, "mode=raw&lights=0&star=0&windows=0&aurora=0&smoke=0&snow=0&snow_cover=0&santa=0"],
	rawbig: [1200, 700, "mode=raw&message=Frohe%20Weihnachten%20und%20ein%20gutes%20neues%20Jahr%20ihr%20Lieben!"],
	rawnarrow: [215, 850, "mode=raw"],
	rawlow: [390, 320, "mode=raw"],
	rawhalf: [300, 700, "mode=raw"],
	rawphone: [390, 392, "mode=raw"],
	rawflat: [1600, 300, "mode=raw"],
	rawhuge: [1600, 1200, "mode=raw&santa=1", 4300],
	night: [700, 850, ""],
	small: [390, 400, ""],
	day: [700, 850, "time_of_day=720&snow=25"],
	dusk: [700, 850, "time_of_day=1000&snow=20"],
	dawn: [700, 850, "time_of_day=465&snow=20&wind=-10"],
	blue: [700, 850, "time_of_day=1050&snow=30"],
	storm: [700, 850, "snow=100&wind=85"],
	stormday: [700, 850, "snow=100&wind=-90&time_of_day=700"],
	bare: [700, 850, "snow=0&snow_cover=0&time_of_day=720&smoke=0"],
	off: [700, 850, "lights=0&star=0&windows=0&aurora=0&smoke=0"],
	big: [700, 850, "flake_size=10&snow=60&message=Frohe%20Weihnachten%20und%20ein%20gutes%20neues%20Jahr%20ihr%20Lieben!"],
	santa: [700, 850, "snow=20", 7500],
	wide: [1200, 700, ""],
	tall: [390, 850, ""],
	smallday: [390, 400, "time_of_day=720"],
};
mkdirSync(out!, { recursive: true });
const browser = await Browser.start(["--force-color-profile=srgb"]);
for (const [name, [w, h, options, wait, scale]] of Object.entries(shots)) {
	if (only.length && !only.includes(name)) continue;
	// The terminal is at the left of these, the board is seen with its cable
	const left = options.includes("mode=raw") && h !== 392 ? 60 : 0;
	await browser.size(w + left, h, scale);
	await browser.open(`${pathToFileURL(resolve(preview!))}#controls=0&terminal=${left}&${options.includes("mode=") ? "" : "mode=scene&"}${options}`);
	await sleep(wait ?? 3000);
	await browser.screenshot(`${out}/${name}.png`);
}
for (const line of browser.console) console.log(line);
await browser.stop();
