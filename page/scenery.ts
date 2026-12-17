// SPDX-License-Identifier: MIT
// Everything that stands still: sky, mountains, village, hut, tree and sign.
// It is painted into a canvas only when something about it changes.
//
// Lengths are CSS pixels. `s` is the scale of the things in the foreground; it
// is 1 in a pane of about 700 x 850.

import { type Palette, type Rgb, clamp, css, lerp, mix, random, smooth } from "./palette.ts";

type Ctx = CanvasRenderingContext2D;
type Point = [x: number, y: number];

export interface Bulb {
	x: number;
	y: number;
	/** Index in LEDS. */
	chain: number;
	phase: number;
}
export interface Mountain {
	/** Outline from the left foot over the peak to the right foot. */
	outline: Point[];
	/** Where the side in the light ends, from the peak down. */
	edge: Point[];
	peak: number;
	/** 0: near, 1: pale in the distance. */
	far: number;
}
export interface Layout {
	w: number;
	h: number;
	s: number;
	/** The mountains, from the back to the front. */
	mountains: Mountain[];
	hut: Point;
	chimney: Point;
	tree: Point;
	treeHeight: number;
	star: Point;
	bulbs: Bulb[];
	sign: Point;
	lamp: Point;
	stars: { x: number; y: number; r: number; a: number }[];
}
export interface Look {
	palette: Palette;
	minutes: number;
	/** All 0..1. */
	cover: number;
	windows: number;
	overcast: number;
	message: string;
}

const WARM: Rgb = [255, 190, 96];
const WARM_HOT: Rgb = [255, 226, 160];
const SHADOW: Rgb = [14, 22, 62];

// ---------------------------------------------------------------- layout

/** Outline of the tree: half of its width at height t (0: top, 1: lowest boughs). */
const TIERS = 7;
const treeWidth = (t: number) => 0.045 + 0.36 * t ** 0.92;

export function layout(w: number, h: number): Layout {
	const s = clamp(Math.min(w / 640, h / 790), 0.3, 2);
	const rnd = random(7);

	// Mountains overlap: the wide and high ones stand in front of a paler range
	const mountains: Mountain[] = [];
	const foot = h * 0.6;
	const mountain = (x: number, top: number, left: number, right: number, far: number) => {
		const y = foot - top;
		const side = (width: number): Point[] => {
			const points: Point[] = [];
			const steps = 7;
			for (let i = 1; i < steps; i++) {
				const t = i / steps;
				// Steep at the peak, flat at the foot, with shoulders
				const out = t ** 1.22 + (i % 2 ? 0.035 : -0.03) * (1 - t) + 0.05 * (rnd() - 0.5);
				points.push([x + width * out, lerp(y, foot, t + (i % 2 ? -0.015 : 0.02))]);
			}
			return [...points, [x + width, foot]];
		};
		const edge: Point[] = [[x, y]];
		for (let i = 1; i <= 8; i++)
			edge.push([x + (right - left) * 0.1 * (i / 8) + top * ((i % 2 ? 0.045 : -0.03) + 0.06 * (rnd() - 0.5) + 0.012 * i), lerp(y, foot, i / 8)]);
		const l = side(-left).reverse();
		mountains.push({ outline: [...l, [x, y], ...side(right)], edge, peak: l.length, far });
	};
	const high = Math.min(h * 0.33, 290 * s);
	for (let x = -60 * s; x < w + 100 * s; x += s * (95 + 60 * rnd())) mountain(x, high * (0.5 + 0.22 * rnd()), s * (110 + 50 * rnd()), s * (110 + 50 * rnd()), 1);
	const span = Math.max(w, 560 * s);
	for (const [x, top, left, right] of [
		[0.93, 0.74, 0.21, 0.24], [0.08, 0.7, 0.26, 0.17], [0.66, 0.66, 0.16, 0.2], [0.345, 1, 0.22, 0.27], [0.52, 0.56, 0.13, 0.15],
	] as const) mountain(w / 2 + (x - 0.5) * Math.max(w, span), high * top, left * span, right * span, 0);

	const hut: Point = [w * 0.235, h * 0.815];
	const tree: Point = [w * 0.755, h * 0.915];
	const treeHeight = 385 * s;
	const bulbs: Bulb[] = [];
	for (let row = 0; row < 8; row++) {
		// Garlands hang from side to side, lower in the middle
		const t = 0.14 + row * 0.108;
		const count = 3 + Math.round(row * 1.45);
		for (let i = 0; i < count; i++) {
			const u = ((i + (row % 2 ? 0.3 : 0.65)) / count) * 2 - 1;
			const tilt = row % 2 ? 0.028 : -0.028;
			const y = t + 0.04 * (1 - u * u) + tilt * u;
			bulbs.push({
				x: tree[0] + u * treeWidth(t) * treeHeight * 0.84,
				y: tree[1] - treeHeight * (1 - y * 0.93),
				chain: (i + row * 2) % 4,
				phase: rnd() * 6.283,
			});
		}
	}

	const stars = [];
	for (let i = 0; i < Math.min(260, (w * h) / 2600); i++) {
		const big = rnd() ** 6;
		stars.push({ x: rnd() * w, y: rnd() ** 1.3 * h * 0.45, r: 0.45 + 0.75 * big, a: 0.25 + 0.5 * rnd() + 0.25 * big });
	}

	return {
		w, h, s, mountains, hut, tree, treeHeight, bulbs, stars,
		chimney: [hut[0] + 49 * s, hut[1] - 157 * s],
		star: [tree[0], tree[1] - treeHeight * 1.015],
		sign: [w * 0.465, h * 0.955],
		lamp: [w * 0.075, h * 0.895],
	};
}

/** Height of the near snow field at x. */
const field = (l: Layout, x: number) =>
	l.h * 0.725 + l.s * (15 * Math.sin((x / l.w) * 4.4 + 0.7) + 7 * Math.sin((x / l.w) * 10.5));

/** Where a flake lands that falls at distance z (0: far, 1: in front). */
export function ground(l: Layout, x: number, z: number): number {
	// The roof of the hut catches the ones in the middle
	const dx = Math.abs(x - l.hut[0]) / l.s;
	if (z > 0.35 && z < 0.55 && dx < 104) return l.hut[1] - (178 - dx * 0.78) * l.s;
	const top = z < 0.3 ? l.h * 0.63 : field(l, x);
	return lerp(top, l.h * 1.04, clamp((z - 0.1) / 0.75) ** 1.4);
}

/** Position of the sun and the moon, 0..1 along their way, or undefined below the horizon. */
export function bodyAt(minutes: number, rise: number, set: number): number | undefined {
	const length = (set - rise + 1440) % 1440;
	const t = ((minutes - rise + 1440) % 1440) / length;
	return t <= 1 ? t : undefined;
}
export function bodyPoint(l: Layout, t: number, height: number): Point {
	return [l.w * lerp(0.06, 0.94, t), l.h * (0.45 - height * Math.sin(Math.PI * t))];
}

// ---------------------------------------------------------------- tools

function polygon(c: Ctx, points: Point[], fill: string | CanvasGradient): void {
	c.beginPath();
	for (const [x, y] of points) c.lineTo(x, y);
	c.closePath();
	c.fillStyle = fill;
	c.fill();
}

function glow(c: Ctx, x: number, y: number, r: number, color: Rgb, alpha: number, flat = 1): void {
	if (alpha < 0.004) return;
	c.save();
	c.translate(x, y);
	c.scale(1, flat);
	const g = c.createRadialGradient(0, 0, 0, 0, 0, r);
	g.addColorStop(0, css(color, alpha));
	g.addColorStop(0.35, css(color, alpha * 0.42));
	g.addColorStop(0.7, css(color, alpha * 0.1));
	g.addColorStop(1, css(color, 0));
	c.fillStyle = g;
	c.fillRect(-r, -r, 2 * r, 2 * r);
	c.restore();
}

/** Snow on an edge: a thick line with a soft lower side. */
function snowLine(c: Ctx, points: Point[], size: number, p: Palette, cover: number): void {
	if (cover < 0.03) return;
	const d = size * (0.25 + 0.75 * cover);
	c.lineCap = c.lineJoin = "round";
	for (const [color, dy, width] of [[p.shade, 0, d], [p.snow, -d * 0.22, d * 0.72]] as const) {
		c.beginPath();
		for (const [x, y] of points) c.lineTo(x, y + dy - d * 0.2);
		c.strokeStyle = css(color, clamp(cover * 6));
		c.lineWidth = width;
		c.stroke();
	}
}

/** A colour in the light of the hour. */
const lit = (p: Palette, color: Rgb): string =>
	css([(color[0] * p.light[0]) / 255, (color[1] * p.light[1]) / 255, (color[2] * p.light[2]) / 255]);

function pane(c: Ctx, p: Palette, look: Look, x: number, y: number, w: number, h: number, bars: boolean): void {
	const on = look.windows * lerp(0.35, 1, p.night);
	const dark = mix([40, 52, 74], p.mid, 0.35);
	const g = c.createLinearGradient(0, y, 0, y + h);
	g.addColorStop(0, css(mix(dark, WARM, on)));
	g.addColorStop(1, css(mix(dark, WARM_HOT, on)));
	c.fillStyle = g;
	c.fillRect(x, y, w, h);
	if (!bars) return;
	c.fillStyle = lit(p, [92, 58, 42]);
	const d = Math.max(0.8, w * 0.09);
	c.fillRect(x + w / 2 - d / 2, y, d, h);
	c.fillRect(x, y + h * 0.45, w, d);
}

// ---------------------------------------------------------------- sky

function paintSky(c: Ctx, l: Layout, look: Look): void {
	const { palette: p, overcast } = look;
	const g = c.createLinearGradient(0, 0, 0, l.h * 0.62);
	g.addColorStop(0, css(p.top));
	g.addColorStop(0.5, css(p.mid));
	g.addColorStop(1, css(p.low));
	c.fillStyle = g;
	c.fillRect(0, 0, l.w, l.h);

	const clear = 1 - overcast;
	const dark = smooth(0.55, 1, p.night) * clear;
	if (dark > 0.02) {
		c.fillStyle = css([222, 232, 255]);
		for (const star of l.stars) {
			c.globalAlpha = star.a * dark;
			c.fillRect(star.x - star.r, star.y - star.r, 2 * star.r, 2 * star.r);
		}
		c.globalAlpha = 1;
	}

	const sun = bodyAt(look.minutes, 460, 1000);
	if (sun !== undefined) {
		const [x, y] = bodyPoint(l, sun, 0.27);
		const high = Math.sin(Math.PI * sun);
		const color = mix([255, 176, 96], [255, 246, 220], smooth(0.1, 0.6, high));
		glow(c, x, y, 330 * l.s, color, 0.8 * clear);
		disc(c, x, y, 19 * l.s, css([255, 252, 238], lerp(1, 0.25, overcast)));
	}
	const moon = bodyAt(look.minutes, 1030, 440);
	if (moon !== undefined) {
		const [x, y] = bodyPoint(l, moon, 0.3);
		const seen = smooth(0.3, 0.9, p.night) * lerp(1, 0.2, overcast);
		const r = 25 * l.s;
		glow(c, x, y, r * 8, [176, 204, 255], 0.42 * seen);
		disc(c, x, y, r, css([247, 244, 226], seen));
		for (const [dx, dy, d] of [[-0.3, -0.25, 0.24], [0.28, 0.1, 0.3], [-0.12, 0.42, 0.17], [0.3, -0.48, 0.12]] as const)
			disc(c, x + dx * r, y + dy * r, d * r, css([205, 208, 208], seen * 0.55));
	}
}

function disc(c: Ctx, x: number, y: number, r: number, fill: string): void {
	c.beginPath();
	c.arc(x, y, r, 0, 6.2832);
	c.fillStyle = fill;
	c.fill();
}

// ---------------------------------------------------------------- distance

function paintMountains(c: Ctx, l: Layout, p: Palette): void {
	const { h, s } = l;
	const base = h * 0.6;
	const rnd = random(21);
	for (const m of l.mountains) {
		const air = m.far ? 0.62 : 0.22;
		const bright = mix(p.snow, p.low, air);
		const dark = mix(p.shade, p.low, air * 0.8);
		polygon(c, m.outline, css(dark));
		polygon(c, [...m.outline.slice(0, m.peak), ...m.edge], css(bright));
		if (m.far) continue;
		// Rock shows where it is steep, and smaller ridges catch the light
		const [px, py] = m.outline[m.peak]!;
		const [rx] = m.outline.at(-1)!;
		const [lx] = m.outline[0]!;
		const height = base - py;
		const rock = css(mix(dark, p.forest, 0.55), 0.5);
		const ledge = css(mix(dark, bright, 0.5), 0.8);
		const groove = css(mix(bright, dark, 0.55), 0.7);
		for (let i = 0; i < 9; i++) {
			const t = 0.12 + 0.75 * rnd();
			const size = height * (0.05 + 0.05 * rnd());
			const y = py + height * t;
			const right = px + (rx - px) * t ** 1.2;
			const x = lerp(px + height * 0.07, right, 0.25 + 0.55 * rnd());
			polygon(c, [[x, y], [x + size * 0.75, y + size * 1.2], [x + size * 0.2, y + size * 0.85], [x - size * 0.1, y + size * 1.7], [x - size * 0.25, y + size * 0.7]], i % 2 ? rock : ledge);
			const left = lerp(px, lx + (px - lx) * (1 - t ** 1.2), 0.3 + 0.5 * rnd());
			polygon(c, [[left, y], [left + size * 0.22, y + size * 0.9], [left + size * 0.05, y + size * 1.9], [left - size * 0.12, y + size * 0.8]], groove);
		}
	}
	const haze = c.createLinearGradient(0, base - 190 * s, 0, base);
	haze.addColorStop(0, css(p.low, 0));
	haze.addColorStop(1, css(p.low, 0.75));
	c.fillStyle = haze;
	c.fillRect(0, base - 190 * s, l.w, 190 * s);
}

function fir(c: Ctx, x: number, y: number, size: number, color: string, snow: string, cover: number): void {
	const tiers = 4;
	for (const pass of [0, 1]) {
		if (pass && cover < 0.05) break;
		c.beginPath();
		for (let i = 0; i < tiers; i++) {
			const top = y - size * (1 - i * 0.2);
			const bottom = y - size * (0.72 - i * 0.235);
			const half = size * (0.1 + i * 0.062);
			if (!pass) {
				c.moveTo(x, top);
				c.lineTo(x + half, bottom);
				c.lineTo(x - half, bottom);
			} else {
				c.moveTo(x, top);
				c.lineTo(x - half, bottom);
				c.lineTo(x - half * 0.35, bottom - size * 0.05);
			}
		}
		c.fillStyle = pass ? snow : color;
		c.globalAlpha = pass ? clamp(cover * 1.2) * 0.75 : 1;
		c.fill();
	}
	c.globalAlpha = 1;
}

function hill(c: Ctx, l: Layout, at: (x: number) => number, top: string, bottom: string, depth: number): void {
	c.beginPath();
	c.moveTo(0, l.h);
	let min = l.h;
	for (let i = 0; i <= 40; i++) {
		const x = (i / 40) * l.w;
		const y = at(x);
		min = Math.min(min, y);
		c.lineTo(x, y);
	}
	c.lineTo(l.w, l.h);
	const g = c.createLinearGradient(0, min, 0, min + depth);
	g.addColorStop(0, top);
	g.addColorStop(1, bottom);
	c.fillStyle = g;
	c.fill();
}

// ---------------------------------------------------------------- village

function house(c: Ctx, p: Palette, look: Look, x: number, y: number, k: number, kind: number): void {
	const walls: Rgb[] = [[168, 92, 72], [196, 160, 118], [126, 98, 92], [186, 178, 168]];
	const w = k * (kind % 2 ? 34 : 24);
	const h = k * (kind % 3 ? 17 : 21);
	const roof = k * 15;
	c.fillStyle = lit(p, walls[kind % 4]!);
	c.fillRect(x - w / 2, y - h, w, h + k * 3);
	const over = k * 3.5;
	const roofColor = lit(p, [92, 62, 62]);
	if (kind % 2) {
		// Ridge along the front
		const at: Point[] = [[x - w / 2 - over, y - h + 1], [x - w / 2 + k * 4, y - h - roof * 0.72], [x + w / 2 - k * 4, y - h - roof * 0.72], [x + w / 2 + over, y - h + 1]];
		polygon(c, at, roofColor);
		if (look.cover > 0.04) {
			const t = 0.35 + 0.6 * look.cover;
			const [a, b, d, e] = at as [Point, Point, Point, Point];
			polygon(c, [b, d, [lerp(d[0], e[0], t), lerp(d[1], e[1], t)], [lerp(b[0], a[0], t), lerp(b[1], a[1], t)]], css(mix(p.snow, p.shade, 0.15)));
			snowLine(c, [b, d], k * 3, p, look.cover);
		}
	} else {
		polygon(c, [[x - w / 2, y - h], [x, y - h - roof], [x + w / 2, y - h]], lit(p, walls[kind % 4]!));
		const eaves: Point[] = [[x - w / 2 - over, y - h + k * 3], [x, y - h - roof], [x + w / 2 + over, y - h + k * 3]];
		c.lineWidth = k * 2.4;
		c.strokeStyle = roofColor;
		c.lineJoin = "round";
		c.beginPath();
		for (const [a, b] of eaves) c.lineTo(a, b);
		c.stroke();
		snowLine(c, eaves, k * 5.5, p, look.cover);
		pane(c, p, look, x - k * 2, y - h - k * 5, k * 4, k * 4.6, false);
	}
	const count = kind % 2 ? 3 : 2;
	for (let i = 0; i < count; i++) pane(c, p, look, x + (i - (count - 1) / 2) * k * 9.5 - k * 2.4, y - h * 0.72, k * 4.8, k * 6, false);
	glow(c, x, y - h * 0.3, k * 34, WARM, 0.3 * look.windows * p.night, 0.6);
}

function church(c: Ctx, p: Palette, look: Look, x: number, y: number, k: number): void {
	const wall: Rgb = [206, 196, 184];
	house(c, p, look, x + k * 23, y, k * 1.15, 3);
	c.fillStyle = lit(p, wall);
	c.fillRect(x - k * 8, y - k * 52, k * 16, k * 55);
	const spire: Point[] = [[x - k * 10.5, y - k * 51], [x, y - k * 102], [x + k * 10.5, y - k * 51]];
	polygon(c, spire, lit(p, [96, 70, 74]));
	if (look.cover > 0.04)
		polygon(c, [spire[0]!, spire[1]!, [x - k * 1.5, y - k * 51]], css(p.snow, 0.3 + 0.6 * look.cover));
	c.fillStyle = lit(p, [214, 178, 96]);
	c.fillRect(x - k * 0.7, y - k * 111, k * 1.4, k * 10);
	c.fillRect(x - k * 3, y - k * 108, k * 6, k * 1.4);
	disc(c, x, y - k * 42, k * 4.6, css(mix([236, 228, 206], WARM_HOT, look.windows * p.night)));
	c.strokeStyle = lit(p, [60, 44, 44]);
	c.lineWidth = k;
	c.beginPath();
	c.moveTo(x, y - k * 45.2);
	c.lineTo(x, y - k * 42);
	c.lineTo(x + k * 2.2, y - k * 41);
	c.stroke();
	for (const dy of [30, 14]) {
		c.save();
		c.beginPath();
		c.arc(x, y - k * dy, k * 2.6, Math.PI, 0);
		c.rect(x - k * 2.6, y - k * dy, k * 5.2, k * 7);
		c.clip();
		pane(c, p, look, x - k * 3, y - k * (dy + 3), k * 6, k * 11, false);
		c.restore();
	}
}

function paintVillage(c: Ctx, l: Layout, look: Look): void {
	const { palette: p, cover } = look;
	const { w, h, s } = l;
	const rnd = random(5);

	// Forest on the far slope
	const slope = (x: number) => h * 0.575 + s * (20 * Math.sin((x / w) * 5 + 2.2) + 8 * Math.sin((x / w) * 13));
	hill(c, l, slope, css(mix(p.forest, p.shade, 0.25 + 0.35 * cover)), css(mix(p.forest, p.shade, 0.6)), h * 0.1);
	const far = css(mix(p.forest, p.low, 0.28));
	const near = css(p.forest);
	const snow = css(mix(p.snow, p.shade, 0.35));
	for (const [color, dy, size] of [[far, -5, 25], [near, 12, 32]] as const) {
		const step = size * 0.36 * s;
		for (let x = -step; x < w + step; x += step * (0.7 + 0.6 * rnd())) {
			// Gaps make the forest look less like a comb
			if (Math.sin(x / (33 * s) + dy) > 0.72) continue;
			fir(c, x, slope(x) + s * (dy + 9 * rnd()), s * size * (0.7 + 0.6 * rnd()), color, snow, cover);
		}
	}

	const crest = (x: number) => h * 0.643 + s * (13 * Math.sin((x / w) * 3.6 + 0.4) + 4 * Math.sin((x / w) * 11));
	const bare = lit(p, [112, 112, 86]);
	hill(c, l, crest, bare, bare, h * 0.1);
	c.globalAlpha = smooth(0, 0.45, cover);
	hill(c, l, crest, css(mix(p.snow, p.shade, 0.25)), css(mix(p.snow, p.shade, 0.75)), h * 0.12);
	c.globalAlpha = 1;

	const k = s * 1.12;
	const places: [number, number, number][] = [
		[0.04, 4, 2], [0.4, 4, 0], [0.455, 13, 1], [0.615, 10, 3], [0.89, 7, 1], [0.955, 2, 2],
	];
	church(c, p, look, w * 0.52, crest(w * 0.52) + 6 * k, k);
	for (const [x, dy, kind] of places) house(c, p, look, w * x, crest(w * x) + dy * k, k, kind);
	for (const x of [0.355, 0.37, 0.64, 0.655, 0.92, 0.008]) fir(c, w * x, crest(w * x) + 13 * k, 38 * k, near, css(mix(p.snow, p.shade, 0.2)), cover);
}

// ---------------------------------------------------------------- foreground

function paintField(c: Ctx, l: Layout, look: Look): void {
	const { palette: p, cover } = look;
	const { w, h, s } = l;
	const grass = lit(p, [104, 108, 76]);
	const soil = lit(p, [70, 66, 54]);
	hill(c, l, (x) => field(l, x), grass, soil, h * 0.28);
	if (cover < 0.98) {
		const rnd = random(11);
		c.strokeStyle = lit(p, [138, 130, 88]);
		c.lineWidth = Math.max(1, s * 1.3);
		c.beginPath();
		for (let i = 0; i < 130; i++) {
			const x = rnd() * w;
			const y = lerp(field(l, x) + 8 * s, h, rnd());
			for (const dx of [-3, 0, 3]) {
				c.moveTo(x, y);
				c.lineTo(x + dx * s, y - 7 * s);
			}
		}
		c.stroke();
	}

	c.globalAlpha = smooth(0, 0.4, cover);
	const layer = (at: (x: number) => number, a: number, b: number, depth: number) =>
		hill(c, l, at, css(mix(p.snow, p.shade, a)), css(mix(p.snow, p.shade, b)), depth);
	layer((x) => field(l, x), 0, 0.5, h * 0.2);
	c.globalAlpha = smooth(0.15, 0.6, cover);
	layer((x) => h * 0.845 + s * (19 * Math.sin((x / w) * 3.3 + 3.4) + 6 * Math.sin((x / w) * 9 + 1)), 0.06, 0.62, h * 0.17);
	// The way from the door to the sign
	const [hx, hy] = l.hut;
	const path: Point[] = [[hx + 10 * s, hy], [hx + 26 * s, hy + 24 * s], [w * 0.36, h * 0.9], [w * 0.37, h * 1.02]];
	c.lineCap = "round";
	for (const [width, color] of [[34, mix(p.snow, p.shade, 0.55)], [24, mix(p.snow, p.shade, 0.38)]] as const) {
		c.beginPath();
		c.moveTo(...path[0]!);
		c.bezierCurveTo(...path[1]!, ...path[2]!, ...path[3]!);
		c.strokeStyle = css(color, 0.75);
		c.lineWidth = width * s;
		c.stroke();
	}
	c.globalAlpha = 1;
}

function paintHut(c: Ctx, l: Layout, look: Look): void {
	const { palette: p, cover } = look;
	const { s } = l;
	const on = look.windows * p.night;
	c.save();
	c.translate(...l.hut);
	c.scale(s, s);

	// Light on the snow in front of the windows
	glow(c, 0, 14, 190, WARM, 0.5 * on, 0.32);

	// Chimney, behind the roof
	c.fillStyle = lit(p, [132, 88, 78]);
	c.fillRect(39, -154, 21, 60);
	c.fillStyle = lit(p, [98, 64, 58]);
	c.fillRect(54, -154, 6, 60);
	c.fillRect(36, -158, 27, 6);
	snowLine(c, [[38, -158], [61, -158]], 9, p, cover);

	// Walls: stone below, logs above
	const left = -80, right = 80;
	const wall: Point[] = [[left, 0], [left, -92], [0, -156], [right, -92], [right, 0]];
	polygon(c, wall, lit(p, [134, 82, 52]));
	c.save();
	c.beginPath();
	for (const [x, y] of wall) c.lineTo(x, y);
	c.clip();
	for (let y = -152; y < -26; y += 9) {
		c.fillStyle = lit(p, [104, 60, 40]);
		c.fillRect(left, y, right - left, 2);
		c.fillStyle = lit(p, [156, 100, 66]);
		c.fillRect(left, y + 2, right - left, 1.5);
	}
	c.fillStyle = lit(p, [120, 116, 120]);
	c.fillRect(left, -27, 160, 27);
	const rnd = random(3);
	for (let y = -26; y < 0; y += 9)
		for (let x = left - 8 * rnd(); x < right; x += 17 + 5 * rnd()) {
			c.fillStyle = lit(p, mix([152, 146, 146], [112, 108, 116], rnd()));
			c.fillRect(x, y, 15, 7.5);
		}
	// Shade under the roof
	c.strokeStyle = css([20, 10, 24], 0.4);
	c.lineWidth = 22;
	c.beginPath();
	c.moveTo(-112, -66);
	c.lineTo(0, -156);
	c.lineTo(112, -66);
	c.stroke();
	c.restore();

	// Windows with shutters
	for (const [x, y, w, h] of [[-62, -72, 30, 30], [32, -72, 30, 30], [-12, -122, 24, 24]] as const) {
		glow(c, x + w / 2, y + h / 2, 46, WARM, 0.5 * on);
		c.fillStyle = lit(p, [226, 214, 196]);
		c.fillRect(x - 3, y - 3, w + 6, h + 6);
		pane(c, p, look, x, y, w, h, true);
		c.fillStyle = lit(p, [150, 44, 44]);
		c.fillRect(x - 13, y - 3, 9.5, h + 6);
		c.fillRect(x + w + 3.5, y - 3, 9.5, h + 6);
		snowLine(c, [[x - 5, y + h + 4], [x + w + 5, y + h + 4]], 6, p, cover);
	}
	// Balcony under the upper window
	c.fillStyle = lit(p, [88, 50, 36]);
	c.fillRect(-35, -94, 70, 4);
	c.fillRect(-35, -81, 70, 3);
	for (let x = -34; x <= 32; x += 7.4) c.fillRect(x, -94, 2.6, 14);
	snowLine(c, [[-35, -95], [35, -95]], 6, p, cover);

	// Door with a wreath
	c.fillStyle = lit(p, [226, 214, 196]);
	c.fillRect(-15, -60, 30, 60);
	c.fillStyle = lit(p, [52, 92, 76]);
	c.fillRect(-12, -57, 24, 57);
	c.fillStyle = lit(p, [40, 74, 62]);
	c.fillRect(-0.7, -57, 1.4, 57);
	c.lineWidth = 4;
	c.strokeStyle = lit(p, [96, 150, 84]);
	c.beginPath();
	c.arc(0, -42, 6.5, 0, 6.2832);
	c.stroke();
	disc(c, 0, -35.5, 2.6, lit(p, [226, 60, 52]));
	disc(c, 8.5, -26, 1.5, lit(p, [230, 190, 96]));
	c.fillStyle = css(p.shade);
	c.fillRect(-20, -3, 40, 5);

	// Roof: boards, then snow
	const eaves: Point[] = [[-108, -70], [0, -164], [108, -70]];
	c.lineJoin = "round";
	c.lineCap = "butt";
	c.strokeStyle = lit(p, [74, 44, 34]);
	c.lineWidth = 9;
	c.beginPath();
	for (const [x, y] of eaves) c.lineTo(x, y);
	c.stroke();
	snowLine(c, [[-106, -75], [0, -168], [106, -75]], 25, p, cover);
	if (cover > 0.25) {
		c.fillStyle = css(mix(p.snow, p.mid, 0.25), 0.9);
		for (let i = 0; i < 15; i++) {
			const x = -103 + i * 14.7;
			const y = -66 - (1 - Math.abs(x) / 108) * 94;
			if (Math.abs(x) < 12) continue;
			c.beginPath();
			c.moveTo(x - 1.8, y);
			c.lineTo(x + 1.8, y);
			c.lineTo(x, y + (5 + ((i * 7) % 11)) * cover);
			c.fill();
		}
	}

	// Snow against the walls
	if (cover > 0.05) {
		c.globalAlpha = clamp(cover * 2);
		for (const [x0, x1, height] of [[-120, -18, 15], [18, 150, 11]] as const) {
			c.beginPath();
			c.moveTo(x0, 6);
			c.quadraticCurveTo(lerp(x0, x1, 0.45), -height * 2 * cover, x1, 6);
			c.fillStyle = css(mix(mix(p.snow, p.shade, 0.18), WARM, 0.16 * on));
			c.fill();
		}
		c.globalAlpha = 1;
	}
	c.restore();
}

function paintTree(c: Ctx, l: Layout, look: Look): void {
	const { palette: p, cover } = look;
	const { s, treeHeight: H } = l;
	const [x, y] = l.tree;
	c.save();
	c.translate(x, y);

	// Shadow, trunk
	glow(c, 0, 2 * s, 190 * s, SHADOW, 0.5, 0.2);
	c.fillStyle = lit(p, [94, 62, 46]);
	c.fillRect(-9 * s, -H * 0.1, 18 * s, H * 0.11);

	const rnd = random(17);
	for (let tier = TIERS - 1; tier >= 0; tier--) {
		const t1 = (tier + 1) / TIERS;
		const top = -H * (1 - (tier / TIERS) * 0.8);
		const low = -H * (1 - t1 * 0.93);
		const half = treeWidth(t1) * H;
		const tips = 5 + tier * 2;
		// The tips of the boughs hang in an arc and end in points
		const edge: Point[] = [];
		for (let i = 0; i <= tips * 2; i++) {
			const u = (i / (tips * 2)) * 2 - 1;
			const sag = (1 - u * u) * half * 0.2;
			const out = i % 2 === 0;
			edge.push([u * half * (out ? 1 : 0.97), low + sag + (out ? 5 * s + rnd() * 4 * s : -9 * s)]);
		}
		const g = c.createLinearGradient(0, top, 0, low + half * 0.2);
		g.addColorStop(0, lit(p, [20, 58, 50]));
		g.addColorStop(0.75, lit(p, [44, 104, 78]));
		g.addColorStop(1, lit(p, [64, 130, 92]));
		c.beginPath();
		c.moveTo(0, top);
		c.quadraticCurveTo(half * 0.34, lerp(top, low, 0.62), ...edge.at(-1)!);
		for (const q of edge.toReversed()) c.lineTo(...q);
		c.quadraticCurveTo(-half * 0.34, lerp(top, low, 0.62), 0, top);
		c.fillStyle = g;
		c.fill();

		// Needles: strokes that follow the boughs
		c.strokeStyle = lit(p, [92, 156, 112]);
		c.globalAlpha = 0.32;
		c.lineWidth = Math.max(0.7, 1.1 * s);
		c.beginPath();
		for (let i = 0; i < tips * 3; i++) {
			const u = rnd() * 2 - 1;
			const v = 0.45 + 0.5 * rnd();
			const px = u * half * v;
			const py = lerp(top, low, v) + (1 - u * u) * half * 0.16 * v;
			c.moveTo(px, py);
			c.lineTo(px + u * 9 * s, py + 8 * s);
		}
		c.stroke();
		c.globalAlpha = 1;

		// Snow lies along the boughs, thicker towards the tips
		if (cover > 0.03) {
			const alpha = clamp(cover * 1.6);
			for (let i = 0; i < edge.length; i += 2) {
				const [ex, ey] = edge[i]!;
				const angle = Math.atan2(ey - lerp(top, low, 0.35), ex);
				const reach = (half / tips) * (0.75 + 0.85 * cover) * (0.7 + 0.6 * rnd());
				const thick = reach * (0.22 + 0.16 * cover);
				c.save();
				c.translate(ex, ey - 5 * s);
				c.rotate(angle);
				for (const [color, dy, k] of [[p.shade, thick * 0.45, 1], [p.snow, 0, 0.92]] as const) {
					// A drop with its round end at the tip
					c.beginPath();
					c.moveTo(-reach * 2.1 * k, dy);
					c.quadraticCurveTo(-reach * 0.5, -thick * 1.5 * k + dy, 0, -thick * 0.7 + dy);
					c.quadraticCurveTo(thick * 0.9, dy, 0, thick * 0.6 + dy);
					c.quadraticCurveTo(-reach * 0.6, thick * 0.9 * k + dy, -reach * 2.1 * k, dy);
					c.fillStyle = css(color, alpha * (dy ? 0.75 : 0.95));
					c.fill();
				}
				c.restore();
			}
		}
	}

	// Presents, half in the snow
	for (const [px, size, box, ribbon] of [
		[-62, 25, [186, 48, 54], [240, 214, 150]], [-33, 17, [62, 110, 168], [236, 236, 240]], [40, 22, [214, 164, 70], [176, 40, 48]],
	] as const) {
		c.fillStyle = lit(p, box);
		c.fillRect(px * s, -(size - 4) * s, size * s, size * s);
		c.fillStyle = lit(p, ribbon);
		c.fillRect((px + size * 0.42) * s, -(size - 4) * s, size * 0.17 * s, size * s);
		c.fillRect((px - 1) * s, -(size - 4) * s, (size + 2) * s, 4 * s);
		snowLine(c, [[(px + 2) * s, -(size - 4) * s], [(px + size - 2) * s, -(size - 4) * s]], 5 * s, p, cover);
	}
	if (cover > 0.05) {
		c.globalAlpha = clamp(cover * 2);
		c.beginPath();
		c.moveTo(-150 * s, 16 * s);
		c.quadraticCurveTo(-20 * s, -16 * s * cover, 140 * s, 16 * s);
		c.fillStyle = css(mix(p.snow, p.shade, 0.2));
		c.fill();
		c.globalAlpha = 1;
	}
	c.restore();

	// The wires of the light chains
	c.strokeStyle = css([8, 22, 26], 0.5);
	c.lineWidth = Math.max(0.7, s);
	c.beginPath();
	let last: Bulb | undefined;
	for (const b of l.bulbs) {
		if (last && b.x > last.x) c.lineTo(b.x, b.y - 2 * s);
		else c.moveTo(b.x, b.y - 2 * s);
		last = b;
	}
	c.stroke();

	// The bulbs and the star when they are off; the light is drawn by scene.ts
	const glass: Rgb[] = [[176, 60, 54], [58, 140, 84], [64, 98, 176], [190, 138, 60]];
	for (const b of l.bulbs) disc(c, b.x, b.y, 2.6 * s, lit(p, glass[b.chain]!));
	const [sx, sy] = l.star;
	const points: Point[] = [];
	for (let i = 0; i < 10; i++) {
		const r = (i % 2 ? 7 : 16) * s;
		points.push([sx + r * Math.sin((i * Math.PI) / 5), sy - r * Math.cos((i * Math.PI) / 5)]);
	}
	polygon(c, points, lit(p, [236, 196, 98]));
}

function paintLamp(c: Ctx, l: Layout, look: Look): void {
	const { palette: p, cover } = look;
	const { s } = l;
	const on = look.windows * p.night;
	c.save();
	c.translate(...l.lamp);
	c.scale(s, s);
	glow(c, 0, 4, 120, WARM, 0.5 * on, 0.28);
	c.fillStyle = lit(p, [44, 46, 60]);
	c.fillRect(-2.5, -120, 5, 122);
	c.fillRect(-6, -8, 12, 10);
	c.fillRect(-9, -124, 18, 4);
	polygon(c, [[-7, -124], [-10, -148], [10, -148], [7, -124]], css(mix(mix([90, 104, 130], p.mid, 0.4), WARM_HOT, look.windows * lerp(0.4, 1, p.night))));
	c.fillRect(-0.8, -148, 1.6, 24);
	c.fillStyle = lit(p, [44, 46, 60]);
	polygon(c, [[-13, -148], [0, -162], [13, -148]], lit(p, [44, 46, 60]));
	snowLine(c, [[-12, -149], [0, -162], [12, -149]], 7, p, cover);
	glow(c, 0, -136, 95, WARM, 0.62 * on);
	c.restore();
}

function paintSnowman(c: Ctx, l: Layout, look: Look): void {
	const { palette: p, cover } = look;
	const seen = smooth(0.2, 0.45, cover);
	if (seen < 0.02) return;
	const { s, w, h } = l;
	c.save();
	c.translate(w * 0.19, h * 0.955);
	c.scale(s, s);
	c.globalAlpha = seen;
	glow(c, 8, 1, 48, SHADOW, 0.4, 0.25);
	for (const [y, r] of [[-20, 24], [-54, 17], [-81, 12.5]] as const) {
		const g = c.createRadialGradient(-r * 0.35, y - r * 0.4, r * 0.2, 0, y, r * 1.05);
		g.addColorStop(0, css(p.snow));
		g.addColorStop(0.6, css(mix(p.snow, p.shade, 0.35)));
		g.addColorStop(1, css(mix(p.snow, p.shade, 0.95)));
		c.beginPath();
		c.arc(0, y, r, 0, 6.2832);
		c.fillStyle = g;
		c.fill();
	}
	const coal = lit(p, [34, 32, 40]);
	for (const [x, y] of [[-4.5, -84], [4, -84.5], [0, -60], [0.5, -51], [0, -42]] as const) disc(c, x, y, 1.8, coal);
	polygon(c, [[0, -81], [17, -77.5], [0, -77]], lit(p, [240, 138, 52]));
	c.strokeStyle = lit(p, [84, 58, 46]);
	c.lineWidth = 2.2;
	c.lineCap = "round";
	c.beginPath();
	c.moveTo(-14, -58);
	c.lineTo(-38, -74);
	c.moveTo(-31, -69);
	c.lineTo(-33, -80);
	c.moveTo(14, -58);
	c.lineTo(37, -69);
	c.moveTo(30, -66);
	c.lineTo(40, -60);
	c.stroke();
	c.strokeStyle = lit(p, [200, 52, 56]);
	c.lineWidth = 6.5;
	c.beginPath();
	c.moveTo(-11, -70);
	c.quadraticCurveTo(0, -64, 11, -70);
	c.moveTo(8, -68);
	c.lineTo(13, -48);
	c.stroke();
	c.fillStyle = coal;
	c.fillRect(-15, -93, 30, 3.4);
	c.fillRect(-9.5, -110, 19, 18);
	c.fillStyle = lit(p, [200, 52, 56]);
	c.fillRect(-9.5, -97, 19, 4);
	snowLine(c, [[-8, -110], [8, -110]], 5, p, cover);
	c.restore();
}

/** Break the text into at most `max` lines that fit, at the largest size that does. */
function fitText(c: Ctx, text: string, width: number, height: number, min: number, max: number): { lines: string[]; size: number } {
	let best = { lines: [text], size: min };
	for (let size = max; size >= min; size--) {
		c.font = signFont(size);
		const lines: string[] = [];
		for (const word of text.split(/\s+/)) {
			const last = lines.at(-1);
			if (last !== undefined && c.measureText(`${last} ${word}`).width <= width) lines[lines.length - 1] = `${last} ${word}`;
			else lines.push(word);
		}
		best = { lines, size };
		if (lines.length * size * 1.16 <= height && lines.every((line) => c.measureText(line).width <= width)) return best;
	}
	return best;
}
const signFont = (size: number) => `600 ${size}px "Iowan Old Style", "Palatino Linotype", Palatino, "Noto Serif", Georgia, serif`;

function paintSign(c: Ctx, l: Layout, look: Look): void {
	const { palette: p, cover } = look;
	const message = look.message.trim();
	const s = Math.max(l.s, 0.62);
	c.save();
	c.translate(...l.sign);
	c.scale(s, s);
	const w = 156, h = 62, top = -112;
	glow(c, 4, 2, 70, SHADOW, 0.4, 0.2);
	for (const x of [-56, 48]) {
		c.fillStyle = lit(p, [104, 70, 48]);
		c.fillRect(x, top - 8, 9, 12 - top);
		c.fillStyle = lit(p, [74, 48, 36]);
		c.fillRect(x + 6, top - 8, 3, 12 - top);
	}
	c.save();
	c.rotate(-0.018);
	// Painted wood keeps some light at night, so that the text can be read
	const wood = (color: Rgb) => lit({ ...p, light: mix(p.light, [255, 222, 176], 0.42 * look.windows * p.night + 0.1) }, color);
	c.fillStyle = wood([96, 60, 40]);
	c.fillRect(-w / 2, top + 2, w, h + 2);
	for (let i = 0; i < 3; i++) {
		c.fillStyle = wood(i % 2 ? [158, 106, 68] : [170, 116, 76]);
		c.fillRect(-w / 2 + 1, top + i * (h / 3), w - 2, h / 3 - 1.4);
	}
	c.strokeStyle = wood([132, 86, 56]);
	c.lineWidth = 0.8;
	c.beginPath();
	for (const [x, y, d] of [[-70, 8, 46], [-8, 13, 60], [-60, 30, 70], [22, 35, 44], [-66, 51, 38], [0, 55, 66]] as const) {
		c.moveTo(x, top + y);
		c.quadraticCurveTo(x + d / 2, top + y - 2, x + d, top + y + 0.5);
	}
	c.stroke();
	for (const x of [-51, 53]) for (const y of [10, 51]) disc(c, x, top + y, 1.5, wood([64, 44, 36]));
	if (message) {
		const { lines, size } = fitText(c, message, w - 16, h - 6, 9, 25);
		c.font = signFont(size);
		c.textAlign = "center";
		c.textBaseline = "middle";
		const pitch = size * 1.16;
		lines.forEach((line, i) => {
			const y = top + h / 2 + (i - (lines.length - 1) / 2) * pitch + size * 0.05;
			c.fillStyle = css([40, 20, 12], 0.55);
			c.fillText(line, 0, y + 1.2, w - 8);
			c.fillStyle = css(mix([255, 246, 224], p.snow, 0.15));
			c.fillText(line, 0, y, w - 8);
		});
	}
	snowLine(c, [[-w / 2 + 3, top - 1], [w / 2 - 3, top - 1]], 13, p, cover);
	c.restore();
	if (cover > 0.05) {
		c.globalAlpha = clamp(cover * 2);
		c.beginPath();
		c.moveTo(-86, 9);
		c.quadraticCurveTo(-30, -20 * cover, 4, 2);
		c.quadraticCurveTo(50, -22 * cover, 88, 9);
		c.fillStyle = css(mix(p.snow, p.shade, 0.22));
		c.fill();
		c.globalAlpha = 1;
	}
	c.restore();
}

function paintFence(c: Ctx, l: Layout, look: Look): void {
	const { palette: p, cover } = look;
	const { s, w } = l;
	const y = (x: number) => field(l, x) + 20 * s;
	const from = w * 0.4, to = w * 1.02, step = 25 * s;
	c.strokeStyle = lit(p, [112, 80, 62]);
	c.lineCap = "round";
	c.lineWidth = 2.6 * s;
	for (const dy of [-13, -6]) {
		c.beginPath();
		for (let x = from; x <= to; x += step) c.lineTo(x, y(x) + dy * s);
		c.stroke();
	}
	for (let x = from; x <= to; x += step) {
		c.fillStyle = lit(p, [94, 66, 54]);
		c.fillRect(x - 2.2 * s, y(x) - 18 * s, 4.4 * s, 22 * s);
		snowLine(c, [[x - 1.6 * s, y(x) - 18 * s], [x + 1.6 * s, y(x) - 18 * s]], 6 * s, p, cover);
	}
}

/** Paint the whole scene. The context is scaled to CSS pixels. */
export function paintScenery(c: Ctx, l: Layout, look: Look): void {
	paintSky(c, l, look);
	paintMountains(c, l, look.palette);
	paintVillage(c, l, look);
	paintField(c, l, look);
	paintFence(c, l, look);
	paintHut(c, l, look);
	paintTree(c, l, look);
	paintLamp(c, l, look);
	paintSnowman(c, l, look);
	paintSign(c, l, look);
}
