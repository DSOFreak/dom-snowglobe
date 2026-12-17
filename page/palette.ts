// SPDX-License-Identifier: MIT
// Colours of the scene over the day.

export type Rgb = readonly [number, number, number];

export const clamp = (v: number, min = 0, max = 1): number => (v < min ? min : v > max ? max : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const smooth = (a: number, b: number, v: number): number => {
	const t = clamp((v - a) / (b - a));
	return t * t * (3 - 2 * t);
};
export const mix = (a: Rgb, b: Rgb, t: number): Rgb => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
export const css = (c: Rgb, alpha = 1): string =>
	`rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${Math.round(alpha * 1000) / 1000})`;
const hex = (s: string): Rgb => [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16)) as unknown as Rgb;

/** A small random number generator with a seed: the same village every time. */
export function random(seed: number): () => number {
	let a = seed;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

export interface Palette {
	/** Sky from top to horizon. */
	top: Rgb;
	mid: Rgb;
	low: Rgb;
	/** Snow in the light and in the shade. */
	snow: Rgb;
	shade: Rgb;
	/** Forest in the distance. */
	forest: Rgb;
	/** Light that falls on walls, wood and trees: a factor of 0..255. */
	light: Rgb;
	/** 0: day, 1: night. */
	night: number;
}

type Key = { at: number } & Palette;
const key = (at: number, night: number, ...c: string[]): Key => {
	const [top, mid, low, snow, shade, forest, light] = c.map(hex) as [Rgb, Rgb, Rgb, Rgb, Rgb, Rgb, Rgb];
	return { at, night, top, mid, low, snow, shade, forest, light };
};

//                         top       middle    horizon   snow      shade     forest    light
const NIGHT = ["060b1f", "10204a", "35508a", "8fa9dc", "33487f", "0f1d3d", "5f70a6"] as const;
const DAY = ["4f93d2", "93c4e8", "e3f0f6", "ffffff", "b4cdea", "476a86", "ffffff"] as const;
const KEYS: Key[] = [
	key(0, 1, ...NIGHT),
	key(6 * 60, 1, ...NIGHT),
	key(7 * 60 + 15, 0.75, "18234f", "5a5488", "d58d8c", "aab4e2", "4c5a96", "232f58", "8a8bb8"),
	key(8 * 60, 0.25, "3d66a6", "c39bb0", "ffc890", "ffe2d2", "8f9aca", "42567c", "ecc8bc"),
	key(9 * 60 + 30, 0, ...DAY),
	key(15 * 60, 0, ...DAY),
	key(16 * 60 + 20, 0.2, "3f5c9e", "c98fa2", "ffb877", "ffd9c0", "8d8fc4", "3f4c74", "f0bfa6"),
	key(17 * 60 + 10, 0.65, "1c2858", "6d4f86", "f08a62", "c9a8cc", "565a9a", "252c56", "9c84a8"),
	key(18 * 60 + 15, 1, "0a1230", "1d2f66", "5c5f9c", "97a8dc", "394c86", "121f44", "6674aa"),
	key(19 * 60 + 30, 1, ...NIGHT),
	key(24 * 60, 1, ...NIGHT),
];

/** The colours at a time of day in minutes, under a sky that is `overcast` (0..1). */
export function palette(minutes: number, overcast: number): Palette {
	const i = Math.max(1, KEYS.findIndex((k) => k.at >= minutes));
	const a = KEYS[i - 1]!;
	const b = KEYS[i]!;
	const t = clamp((minutes - a.at) / (b.at - a.at));
	const night = lerp(a.night, b.night, t);
	const cloud: Rgb = mix([196, 207, 220], [38, 49, 84], night);
	const sky = (name: "top" | "mid" | "low") => mix(mix(a[name], b[name], t), cloud, overcast * 0.75);
	return {
		top: sky("top"),
		mid: sky("mid"),
		low: sky("low"),
		snow: mix(a.snow, b.snow, t),
		shade: mix(a.shade, b.shade, t),
		forest: mix(mix(a.forest, b.forest, t), cloud, overcast * 0.35),
		light: mix(a.light, b.light, t),
		night,
	};
}
