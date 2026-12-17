// SPDX-License-Identifier: MIT
// 7-segment digits: which segments make a figure, and how they look.

/** Bits of the segments: a top, then clockwise to f, g in the middle, and the point. */
const A = 1, B = 2, C = 4, D = 8, E = 16, F = 32, G = 64, POINT = 128;

const FIGURES: Record<string, number> = {
	0: A | B | C | D | E | F, 1: B | C, 2: A | B | G | E | D, 3: A | B | G | C | D, 4: F | G | B | C,
	5: A | F | G | C | D, 6: A | F | G | E | C | D, 7: A | B | C, 8: A | B | C | D | E | F | G, 9: A | B | C | D | F | G,
	"-": G, " ": 0,
};

/** A number at the right end of `width` digits. What does not fit is cut off at the left, as a counter rolls over. */
export function encodeNumber(value: number, width: number): number[] {
	const text = String(value);
	return [...(text.length > width ? text.slice(-width) : text.padStart(width))].map((c) => FIGURES[c]!);
}

/** Proportions, in heights of a digit. */
export const PITCH = 0.78;
export const BODY = 1.4;
const WIDTH = 0.52;
const THICK = 0.125;
const SLANT = 0.14;

type Ctx = CanvasRenderingContext2D;

/** Add the outline of segments to the path. The middle of the digit is at 0, 0. */
function trace(c: Ctx, h: number, mask: number): void {
	const w = (WIDTH - THICK) * h / 2, t = (THICK * h) / 2, half = ((1 - THICK) * h) / 2;
	const gap = Math.max(0.4, h * 0.012);
	const point = (x: number, y: number, first = false) => (first ? c.moveTo : c.lineTo).call(c, x - y * SLANT, y);
	const bar = (x0: number, y0: number, x1: number, y1: number) => {
		// A hexagon along the line, `gap` short of its ends
		const dx = Math.sign(x1 - x0), dy = Math.sign(y1 - y0);
		x0 += dx * gap; x1 -= dx * gap; y0 += dy * gap; y1 -= dy * gap;
		point(x0, y0, true);
		point(x0 + (dx + dy) * t, y0 + (dy - dx) * t);
		point(x1 - (dx - dy) * t, y1 - (dy + dx) * t);
		point(x1, y1);
		point(x1 - (dx + dy) * t, y1 - (dy - dx) * t);
		point(x0 + (dx - dy) * t, y0 + (dy + dx) * t);
		c.closePath();
	};
	if (mask & A) bar(-w, -half, w, -half);
	if (mask & B) bar(w, -half, w, 0);
	if (mask & C) bar(w, 0, w, half);
	if (mask & D) bar(-w, half, w, half);
	if (mask & E) bar(-w, 0, -w, half);
	if (mask & F) bar(-w, -half, -w, 0);
	if (mask & G) bar(-w, 0, w, 0);
	if (mask & POINT) {
		c.moveTo(w + h * 0.2, half);
		c.arc(w + h * 0.13, half, h * 0.07, 0, 7);
	}
}

/** All segments of a digit in the current colour: what is seen of them while they are off. */
export function unlit(c: Ctx, x: number, y: number, h: number): void {
	c.save();
	c.translate(x, y);
	c.beginPath();
	trace(c, h, 255);
	c.fill();
	c.restore();
}

/** Digits that are on, with their glow: drawn once for each character, then copied. */
export class Glyphs {
	#h: number;
	#ratio: number;
	#color: string;
	#glow: string;
	#cache = new Map<number, HTMLCanvasElement>();

	constructor(h: number, ratio: number, color: string, glow: string) {
		this.#h = h;
		this.#ratio = ratio;
		this.#color = color;
		this.#glow = glow;
	}

	draw(c: Ctx, x: number, y: number, mask: number): void {
		if (!mask) return;
		const size = this.#h * 1.5;
		let picture = this.#cache.get(mask);
		if (!picture) {
			picture = document.createElement("canvas");
			picture.width = picture.height = Math.ceil(size * this.#ratio);
			const p = picture.getContext("2d")!;
			p.scale(this.#ratio, this.#ratio);
			p.translate(size / 2, size / 2);
			p.beginPath();
			trace(p, this.#h, mask);
			p.fillStyle = this.#color;
			p.shadowColor = this.#glow;
			p.shadowBlur = this.#h * 0.16 * this.#ratio;
			p.fill();
			p.shadowBlur = 0;
			p.fill();
			this.#cache.set(mask, picture);
		}
		c.drawImage(picture, x - size / 2, y - size / 2, size, size);
	}
}
