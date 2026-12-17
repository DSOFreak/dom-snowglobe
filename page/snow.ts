// SPDX-License-Identifier: MIT
// The falling snow. A flake falls at a distance z (0: far away, 1: close), which
// decides its size, its speed and where it lands.

import { clamp, lerp, random, smooth } from "./palette.ts";
import { type Layout, ground } from "./scenery.ts";
import { crystal, spot } from "./sprites.ts";

const MAX = 1000;
/** Distances are drawn in bands, each with its own sprite and transparency. */
const BANDS = [
	{ near: 0, far: 0.3, alpha: 0.62 },
	{ near: 0.3, far: 0.62, alpha: 0.85 },
	{ near: 0.62, far: 0.88, alpha: 0.92 },
	{ near: 0.88, far: 1, alpha: 0.6 },
];
/** Bands that flakes are dealt to in turn: many far, few near. */
const DEAL = [0, 1, 0, 1, 2, 0, 1, 0, 2, 1, 0, 1, 0, 2, 1, 3];
/** Seconds until a flake on the ground has become part of the snow. */
const REST = 1.4;

export interface Weather {
	/** Seconds since the last frame, already multiplied by the speed. */
	dt: number;
	time: number;
	/** 0..1 */
	snow: number;
	/** -1..1 */
	wind: number;
	/** 1 is normal. */
	size: number;
	/** 0..1, how much of the snow the machine can afford. */
	quality: number;
}

export class Snow {
	/** How fast the air turns after a shake; fades away. */
	swirl = 0;
	/** Flakes that a shake has added, in parts of the normal number. */
	#extra = 0;
	#n = 0;
	#x = new Float32Array(MAX);
	#y = new Float32Array(MAX);
	#z = new Float32Array(MAX);
	#vx = new Float32Array(MAX);
	#vy = new Float32Array(MAX);
	#phase = new Float32Array(MAX);
	/** Seconds that a landed flake is still visible, 0: it flies. */
	#rest = new Float32Array(MAX);
	#random = random(99);
	#layout: Layout;
	#sprites = [
		spot(16, [255, 255, 255], [[0, 1], [0.5, 0.9], [1, 0]]),
		spot(24, [255, 255, 255], [[0, 1], [0.55, 0.92], [1, 0]]),
		spot(48, [255, 255, 255], [[0, 1], [0.45, 0.88], [1, 0]]),
		spot(64, [255, 255, 255], [[0, 0.85], [0.35, 0.7], [1, 0]]),
	];
	#crystal = crystal();

	constructor(layout: Layout) {
		this.#layout = layout;
	}

	get count(): number {
		return this.#n;
	}

	resize(layout: Layout): void {
		const kx = layout.w / this.#layout.w;
		const ky = layout.h / this.#layout.h;
		for (let i = 0; i < this.#n; i++) {
			this.#x[i]! *= kx;
			this.#y[i]! *= ky;
		}
		this.#layout = layout;
	}

	#target(w: Weather): number {
		const { w: width, h } = this.#layout;
		const full = clamp(((width * h) / 595000) * 640, 190, 760);
		return Math.min(MAX, Math.round(full * w.quality * (w.snow ** 1.25 + this.#extra)));
	}

	#place(i: number, y: number): void {
		const r = this.#random;
		const band = BANDS[DEAL[i % DEAL.length]!]!;
		this.#x[i] = r() * this.#layout.w;
		this.#y[i] = y;
		this.#z[i] = lerp(band.near, band.far, r());
		this.#vx[i] = this.#vy[i] = this.#rest[i] = 0;
		this.#phase[i] = r() * 6.283;
	}

	/** Fill the air at once, as if it had been snowing for a while. */
	scatter(w: Weather): void {
		this.#n = this.#target(w);
		for (let i = 0; i < this.#n; i++) {
			this.#place(i, 0);
			this.#y[i] = this.#random() * Math.min(this.#layout.h, ground(this.#layout, this.#x[i]!, this.#z[i]!));
		}
	}

	/** Throw everything up. `force` is 0..1; a point keeps it local, as a snowball. */
	shake(force: number, at?: [x: number, y: number]): void {
		const r = this.#random;
		const { w, h, s } = this.#layout;
		const push = (i: number, k: number) => {
			this.#rest[i] = 0;
			this.#vx[i]! += (r() - 0.5) * 900 * k * s;
			this.#vy[i]! -= (0.15 + r()) * 620 * k * s;
		};
		for (let i = 0; i < this.#n; i++) {
			const d = at ? Math.hypot(this.#x[i]! - at[0], this.#y[i]! - at[1]) / (170 * s) : 0;
			push(i, force * (at ? Math.max(0.12, 1 - d) : 1));
		}
		this.#extra = Math.min(0.75, this.#extra + 0.6 * force);
		if (!at) this.swirl = (r() < 0.5 ? -1 : 1) * Math.min(2.2, Math.abs(this.swirl) + 2 * force);
		// Snow from the ground joins in
		const more = Math.min(MAX - this.#n, Math.round(170 * force));
		for (let k = 0; k < more; k++) {
			const i = this.#n++;
			this.#place(i, 0);
			if (at) {
				this.#x[i] = at[0] + (r() - 0.5) * 30 * s;
				this.#y[i] = at[1] + (r() - 0.5) * 30 * s;
			} else {
				this.#x[i] = r() * w;
				this.#y[i] = Math.min(h, ground(this.#layout, this.#x[i]!, this.#z[i]!)) - 2;
			}
			push(i, force * 1.25);
		}
	}

	/** The pane was moved: the snow stays behind. */
	push(dx: number, dy: number): void {
		for (let i = 0; i < this.#n; i++) {
			const k = 0.4 + this.#z[i]!;
			this.#vx[i]! -= dx * k;
			this.#vy[i]! -= dy * k;
		}
	}

	step(w: Weather): void {
		const { w: width, h, s } = this.#layout;
		const { dt, time } = w;
		const target = this.#target(w);
		// A few more in each frame, so that snow begins slowly
		for (let k = Math.ceil(dt * 160); k > 0 && this.#n < target; k--) this.#place(this.#n++, -10 - this.#random() * h * 0.2);

		const scale = lerp(0.62, 1, clamp(s));
		const drag = Math.exp(-1.5 * dt);
		const turn = this.swirl;
		const calm = 1 - 0.75 * Math.abs(w.wind);
		const gust = w.wind * (1 + 0.35 * Math.sin(time * 0.83) + 0.22 * Math.sin(time * 2.1 + 1));
		this.swirl *= Math.exp(-0.55 * dt);
		this.#extra *= Math.exp(-0.16 * dt);

		for (let i = 0; i < this.#n; i++) {
			if (this.#rest[i]! > 0) {
				if ((this.#rest[i]! -= dt) <= 0) {
					if (this.#n > target) this.#remove(i--);
					else this.#place(i, -10 - 50 * this.#random());
				}
				continue;
			}
			const z = this.#z[i]!;
			let x = this.#x[i]!;
			let y = this.#y[i]!;
			const speed = (20 + 88 * z) * scale;
			const blow = gust * (70 + 520 * z) * scale * (1 + 0.25 * Math.sin(y * 0.011 + time * 1.7));
			const sway = Math.sin(time * 1.1 + this.#phase[i]!) * (6 + 16 * z) * calm;
			this.#vx[i]! *= drag;
			this.#vy[i]! *= drag;
			x += (blow + sway + this.#vx[i]! - turn * (y - h * 0.55) * 0.7) * dt;
			y += (speed + this.#vy[i]! + turn * (x - width * 0.5) * 0.5) * dt;
			if (x < -12) x += width + 24;
			else if (x > width + 12) x -= width + 24;
			if (y < -60) y = -60;
			if (y > h * 0.5 && this.#vy[i]! > -60) {
				const floor = ground(this.#layout, x, z);
				if (y >= floor) {
					y = Math.min(y, floor + 6);
					this.#rest[i] = y > h + 8 ? 0.001 : REST;
				}
			}
			this.#x[i] = x;
			this.#y[i] = y;
		}
	}

	#remove(i: number): void {
		const last = --this.#n;
		if (i === last) return;
		for (const a of [this.#x, this.#y, this.#z, this.#vx, this.#vy, this.#phase, this.#rest]) a[i] = a[last]!;
	}

	draw(c: CanvasRenderingContext2D, w: Weather, ratio: number): void {
		const scale = lerp(0.7, 1, clamp(this.#layout.s)) * w.size;
		const crystals = smooth(0.9, 1.6, w.size * lerp(0.8, 1, clamp(this.#layout.s)));
		for (const [b, band] of BANDS.entries()) {
			const sprite = this.#sprites[b]!;
			// In a storm flakes become streaks along their way
			const z = (band.near + band.far) / 2;
			const vx = w.wind * (70 + 520 * z);
			const vy = 20 + 88 * z;
			const v = Math.hypot(vx, vy);
			const stretch = 1 + clamp((v - 190) / 200, 0, 1.6);
			const cos = vx / v, sin = vy / v;
			const turned = stretch > 1.02;
			for (let i = 0; i < this.#n; i++) {
				const zi = this.#z[i]!;
				if (zi < band.near || (zi >= band.far && zi < 1)) continue;
				const r = (0.95 + 1.5 * zi + 4.4 * zi * zi * zi) * scale * (b === 3 ? 1.5 : 1);
				const x = this.#x[i]!, y = this.#y[i]!;
				const rest = this.#rest[i]!;
				c.globalAlpha = band.alpha * (rest > 0 ? clamp(rest / REST) : 1);
				if (crystals > 0 && b >= 1 && b < 3 && i % 3 === 0 && r > 3.3 && !turned) {
					const a = this.#phase[i]! + y * 0.012;
					const ca = Math.cos(a) * ratio, sa = Math.sin(a) * ratio;
					const q = r * 1.7;
					c.setTransform(ca, sa, -sa, ca, x * ratio, y * ratio);
					c.drawImage(this.#crystal, -q, -q, 2 * q, 2 * q);
					c.setTransform(ratio, 0, 0, ratio, 0, 0);
				} else if (turned && rest <= 0) {
					const k = ratio * stretch, n = ratio / Math.sqrt(stretch);
					c.setTransform(cos * k, sin * k, -sin * n, cos * n, x * ratio, y * ratio);
					c.drawImage(sprite, -r, -r, 2 * r, 2 * r);
				} else {
					if (turned) c.setTransform(ratio, 0, 0, ratio, 0, 0);
					c.drawImage(sprite, x - r, y - r, 2 * r, 2 * r);
				}
			}
			if (turned) c.setTransform(ratio, 0, 0, ratio, 0, 0);
		}
		c.globalAlpha = 1;
	}
}
