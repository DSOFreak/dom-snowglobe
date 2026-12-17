// SPDX-License-Identifier: MIT
// The globe as a circuit board with LEDs and 7-segment displays (mode "raw").
// Each part shows one file of the driver, and has its name printed beside it.
//
//   parts, print, traces     painted once for each size
//   ambient light            a veil over them, by time_of_day
//   displays, single LEDs    drawn when they change
//   LEDs in the globe        drawn in every frame, if they are lit

import { type BoardLayout, type Display, groundLine, layoutBoard } from "./board-layout.ts";
import { cap, colonX, digitX, font, paintBoard } from "./board-paint.ts";
import { type Count, type Param } from "./link.ts";
import { type Rgb, clamp, lerp, palette, random } from "./palette.ts";
import { Glyphs, colon, encode, encodeNumber } from "./segments.ts";
import { spot } from "./sprites.ts";
import type { View, World } from "./view.ts";

const BASE_PIXELS = 3.6e6;
const LIGHT_PIXELS = 1.6e6;
const TREE_COLORS: Rgb[] = [[255, 52, 40], [50, 236, 92], [64, 128, 255], [255, 170, 40]];
const AURORA_COLORS: Rgb[] = [[60, 255, 150], [50, 225, 225], [170, 110, 255]];
/** Flight of the sleigh: seconds until the first, between two, and of one. */
const SANTA_FIRST = 2;
const SANTA_PAUSE = 8;
const SANTA_FLIGHT = 4;
/** Flakes at most, with those that a shake adds, and how fast one falls at speed 100, in radii per second. */
const FLAKES = 330;
const FALL = 0.3;
/** How long an LED of the link lights up, and a digit of the message stays, in seconds. */
const BLINK = 0.09;
const SCROLL = 0.32;

type Ctx = CanvasRenderingContext2D;

/** An LED that is on: white in the middle, with a glow that stays near. */
const lamp = (color: Rgb) => {
	const light = color.map((v) => lerp(v, 255, 0.75)) as unknown as Rgb;
	const picture = spot(64, color, [[0, 1], [0.2, 0.92], [0.34, 0.42], [0.6, 0.13], [1, 0]]);
	picture.getContext("2d")!.drawImage(spot(24, light, [[0, 1], [0.45, 0.8], [1, 0]]), 20, 20);
	return picture;
};

export class Board implements View {
	readonly element = document.createElement("div");
	#world: World;
	#base = document.createElement("canvas");
	#veil = document.createElement("div");
	#slow = document.createElement("canvas");
	#lights = document.createElement("canvas");
	#layout!: BoardLayout;
	#ratio = 1;
	#lightRatio = 1;
	/** Where the canvas of the lights begins. */
	#origin = { x: 0, y: 0 };
	#glyphs = new Map<string, Glyphs>();

	/** What each display and single LED shows now. */
	#shown = new Map<string, string>();
	#message = { text: "", digits: [] as number[], since: 0 };
	#clock = 0;
	#blink = { in: -1, out: -1 };
	#pressed = false;
	#on = true;
	#santaAt: number;
	#santaWay = 1;

	// The flakes, in radii from the middle of the globe
	#x = new Float32Array(FLAKES);
	#y = new Float32Array(FLAKES);
	#vx = new Float32Array(FLAKES);
	#vy = new Float32Array(FLAKES);
	#pace = new Float32Array(FLAKES);
	#n = 0;
	#random = random(7);
	/** The matrix: brightness of each place, and which place has an LED. */
	#side = 0;
	#level = new Float32Array(0);
	#lit = new Float32Array(0);
	#places: number[] = [];

	#white = lamp([190, 215, 255]);
	#warm = lamp([255, 190, 90]);
	#grey = lamp([200, 190, 255]);
	#tree = TREE_COLORS.map(lamp);
	#aurora = AURORA_COLORS.map(lamp);

	constructor(world: World) {
		this.#world = world;
		this.#santaAt = world.time + SANTA_FIRST;
		const full = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;";
		this.element.style.cssText = full + "background:radial-gradient(90% 80% at 35% 25%,#39434a,#1d2429 60%,#12171b)";
		this.#base.style.cssText = this.#slow.style.cssText = full;
		this.#veil.style.cssText = full + "background:#020712;opacity:0";
		this.#lights.style.cssText = "position:absolute;pointer-events:none";
		this.element.append(this.#base, this.#veil, this.#slow, this.#lights);
	}

	describe(message: string): string {
		return `Snow globe on a circuit board, with LEDs and 7-segment displays. The message says: ${message}`;
	}

	get settled(): boolean {
		return true;
	}

	// ------------------------------------------------------------ size

	resize(w: number, h: number): void {
		const measure = this.#base.getContext("2d")!;
		measure.font = font(100, true);
		const advance = measure.measureText("0").width / 100;
		const l = (this.#layout = layoutBoard(w, h, advance));
		const { dpr } = this.#world;
		const set = (canvas: HTMLCanvasElement, width: number, height: number, pixels: number, most: number): number => {
			const ratio = Math.min(dpr, most, Math.sqrt(pixels / (width * height)));
			canvas.width = Math.round(width * ratio);
			canvas.height = Math.round(height * ratio);
			return ratio;
		};
		let ratio = set(this.#base, w, h, BASE_PIXELS, 3);
		const c = this.#base.getContext("2d")!;
		c.setTransform(ratio, 0, 0, ratio, 0, 0);
		paintBoard(c, l);

		ratio = this.#ratio = set(this.#slow, w, h, BASE_PIXELS, 2);
		this.#slow.getContext("2d")!.setTransform(ratio, 0, 0, ratio, 0, 0);
		const reach = l.r * 1.04;
		this.#origin = { x: Math.floor(l.cx - reach), y: Math.floor(l.cy - reach) };
		const size = Math.ceil(2 * reach);
		this.#lightRatio = set(this.#lights, size, size, LIGHT_PIXELS, 2);
		Object.assign(this.#lights.style, { left: `${this.#origin.x}px`, top: `${this.#origin.y}px`, width: `${size}px`, height: `${size}px` });

		this.#shown.clear();
		this.#glyphs.clear();

		this.#side = l.matrix.columns.length;
		this.#level = new Float32Array(this.#side ** 2);
		this.#lit = new Float32Array(this.#side ** 2);
		const x0 = l.matrix.columns[0]!, y0 = l.matrix.rows[0]!;
		this.#places = l.snow.map((s) => Math.round((s.y - y0) / l.matrix.pitch) * this.#side + Math.round((s.x - x0) / l.matrix.pitch));
		if (!this.#n || this.#world.still) this.#scatter();
	}

	// ------------------------------------------------------------ control

	santa(): void {
		this.#santaAt = this.#world.time + 0.3;
	}

	signal(way: "in" | "out"): void {
		this.#blink[way] = this.#clock + BLINK;
	}

	button(x: number, y: number): boolean {
		const b = this.#layout.button;
		const reach = Math.max(b.size * 0.65, 22);
		return Math.abs(x - b.x) < reach && Math.abs(y - b.y) < reach;
	}

	press(down: boolean): void {
		this.#pressed = down;
	}

	shake(force: number): void {
		if (this.#world.still) return this.#scatter();
		const r = this.#random;
		// Snow from the ground joins in
		const more = Math.min(FLAKES - this.#n, Math.round(170 * force));
		for (let k = 0; k < more; k++) {
			const i = this.#n++;
			this.#place(i);
			this.#x[i] = (r() - 0.5) * 1.2;
			this.#y[i] = 0.58;
		}
		for (let i = 0; i < this.#n; i++) {
			this.#vx[i]! += (r() - 0.5) * 5 * force;
			this.#vy[i]! -= (0.2 + r()) * 4.2 * force;
		}
	}

	push(dx: number, dy: number): void {
		const { r } = this.#layout;
		for (let i = 0; i < this.#n; i++) {
			this.#vx[i]! -= (dx / r) * 2;
			this.#vy[i]! -= (dy / r) * 2;
		}
	}

	off(): void {
		this.#on = false;
		if (this.#layout) this.draw(0);
	}

	// ------------------------------------------------------------ drawing

	draw(dt: number): boolean {
		const world = this.#world;
		this.#clock = performance.now() / 1000;
		const { night } = palette(world.now.time_of_day, 0);
		const veil = lerp(0, 0.2, night).toFixed(2);
		if (this.#veil.style.opacity !== veil) this.#veil.style.opacity = veil;
		this.#drawSlow();
		if (!world.still) this.#fall(dt);
		else if (this.#n !== this.#target()) this.#scatter();
		this.#drawLights(dt);
		return false;
	}

	#glyph(h: number, color: "red" | "green"): Glyphs {
		const key = `${h}${color}`;
		let glyphs = this.#glyphs.get(key);
		if (!glyphs) {
			glyphs = color === "red" ? new Glyphs(h, this.#ratio, "#ff5340", "rgba(255,40,24,.8)") : new Glyphs(h, this.#ratio, "#7df58d", "rgba(50,230,90,.7)");
			this.#glyphs.set(key, glyphs);
		}
		return glyphs;
	}

	/** Displays and LEDs that seldom change: only those that did are drawn. */
	#drawSlow(): void {
		const l = this.#layout;
		const { state, leds } = this.#world;
		const c = this.#slow.getContext("2d")!;
		for (const d of l.displays) {
			const digits = this.#on ? this.#digits(d) : [];
			const key = digits.join();
			if (this.#shown.get(d.name) === key) continue;
			this.#shown.set(d.name, key);
			const b = d.body;
			c.clearRect(b.x - 6, b.y - 6, b.w + 12, b.h + 12);
			const counter = d.name in state.counts;
			const glyphs = this.#glyph(d.h, counter ? "green" : "red");
			for (const [i, mask] of digits.entries()) glyphs.draw(c, digitX(d, i), d.y, mask);
			if (d.name === "time_of_day" && digits.length) {
				c.fillStyle = "#ff5340";
				colon(c, colonX(d), d.y, d.h);
			}
		}
		const single = (name: string, at: { x: number; y: number }, level: number, picture: HTMLCanvasElement) => {
			const key = (this.#on ? level : 0).toFixed(2);
			if (this.#shown.get(name) === key) return;
			this.#shown.set(name, key);
			const r = l.ledSize * 2.6;
			c.clearRect(at.x - r, at.y - r, 2 * r, 2 * r);
			if (key === "0.00") return;
			c.globalAlpha = Number(key);
			c.drawImage(picture, at.x - r, at.y - r, 2 * r, 2 * r);
			c.globalAlpha = 1;
		};
		for (const [i, at] of l.chains.entries()) single(`chain${i}`, at, leds[i]!, this.#tree[i]!);
		const blink = (until: number) => (!this.#world.still && until > this.#clock ? 1 : 0);
		single("enable", l.status.enable, 1, this.#tree[1]!);
		single("connected", l.status.connected, 1, this.#tree[1]!);
		single("rx", l.status.rx, blink(this.#blink.in), this.#tree[3]!);
		single("tx", l.status.tx, blink(this.#blink.out), this.#tree[3]!);
		const pressed = String(this.#pressed);
		if ((this.#shown.get("button") ?? "false") !== pressed) {
			const { x, y, size } = l.button;
			c.clearRect(x - size / 2, y - size / 2, size, size);
			if (this.#pressed) cap(c, x, y, size, true);
		}
		this.#shown.set("button", pressed);
	}

	#digits(d: Display): number[] {
		const { state, still } = this.#world;
		const { values, counts } = state;
		if (d.name === "message") {
			const m = this.#message;
			if (m.text !== state.message) Object.assign(m, { text: state.message, digits: encode(state.message), since: this.#clock });
			const room = d.digits;
			const { digits } = m;
			if (digits.length <= room) return [...Array<number>((room - digits.length) >> 1).fill(0), ...digits];
			// It stands for a moment, then runs, one digit at a time
			const turn = digits.length + 4;
			const step = still ? 0 : Math.max(0, Math.floor((this.#clock - m.since - 1.2) / SCROLL)) % turn;
			return Array.from({ length: room }, (_, i) => digits[(step + i) % turn] ?? 0);
		}
		if (d.name === "time_of_day") {
			const t = values.time_of_day;
			return encode(String(Math.floor(t / 60)).padStart(2, "0") + String(t % 60).padStart(2, "0"));
		}
		return encodeNumber(d.name in counts ? counts[d.name as Count] : values[d.name as Param], d.digits);
	}

	// ------------------------------------------------------------ the snow

	#target(): number {
		return Math.round(160 * (this.#world.now.snow / 100) ** 1.1);
	}

	#place(i: number): void {
		const r = this.#random;
		this.#x[i] = (r() * 2 - 1) * 1.25;
		this.#y[i] = -1 - r() * 0.15;
		this.#vx[i] = this.#vy[i] = 0;
		this.#pace[i] = 0.65 + 0.7 * r();
	}

	#scatter(): void {
		this.#n = this.#target();
		for (let i = 0; i < this.#n; i++) {
			this.#place(i);
			this.#y[i] = this.#random() * 1.65 - 1;
		}
	}

	#fall(dt: number): void {
		const wind = this.#world.now.wind / 100;
		const target = this.#target();
		for (let k = Math.ceil(dt * 60); k > 0 && this.#n < target; k--) this.#place(this.#n++);
		const slow = Math.exp(-dt * 2.4);
		for (let i = 0; i < this.#n; i++) {
			const pace = this.#pace[i]!;
			const fall = FALL * pace * (1 + 0.8 * Math.abs(wind));
			this.#vx[i]! *= slow;
			this.#vy[i]! *= slow;
			this.#x[i]! += dt * (this.#vx[i]! + wind * 1.5 * pace + 0.03 * Math.sin(this.#world.time * 1.3 + i));
			this.#y[i]! += dt * (this.#vy[i]! + fall);
			if (this.#x[i]! > 1.25) this.#x[i]! -= 2.5;
			else if (this.#x[i]! < -1.25) this.#x[i]! += 2.5;
			if (this.#y[i]! < -1.2) this.#y[i] = -1.2;
			if (this.#y[i]! < groundLine(this.#x[i]!)) continue;
			if (this.#n > target) {
				// Fewer flakes: the last one takes its place
				const last = --this.#n;
				for (const a of [this.#x, this.#y, this.#vx, this.#vy, this.#pace]) a[i] = a[last]!;
			} else {
				this.#place(i);
			}
		}
	}

	/** Which LEDs of the matrix the flakes and the snow on the ground light up. */
	#matrix(dt: number): void {
		const { r, matrix } = this.#layout;
		const { now, fresh } = this.#world;
		const side = this.#side, half = (side - 1) / 2;
		const level = this.#level.fill(0);
		const scale = r / matrix.pitch;
		const reach = lerp(0.72, 2.3, (now.flake_size - 1) / 9);
		const bright = lerp(0.85, 1, (now.flake_size - 1) / 9);
		for (let i = 0; i < this.#n; i++) {
			const x = this.#x[i]! * scale + half, y = this.#y[i]! * scale + half;
			for (let gy = Math.max(0, Math.ceil(y - reach)); gy <= y + reach && gy < side; gy++)
				for (let gx = Math.max(0, Math.ceil(x - reach)); gx <= x + reach && gx < side; gx++) {
					const d = 1 - Math.hypot(gx - x, gy - y) / reach;
					if (d > 0) level[gy * side + gx]! += d * bright * 1.75;
				}
		}
		const cover = (now.snow_cover / 100) * lerp(0.45, 1, fresh);
		const fade = dt ? Math.exp(-dt * 11) : 0;
		for (let gy = 0; gy < side; gy++)
			for (let gx = 0; gx < side; gx++) {
				const i = gy * side + gx;
				const u = (gx - half) / scale, v = (gy - half) / scale;
				if (v > 0.5) {
					// Snow fills the globe from the bottom
					const top = lerp(1.0, groundLine(u), cover);
					level[i] = Math.max(v < groundLine(u) ? level[i]! : 0, cover > 0 ? clamp((v - top) * scale + 0.75) * 0.62 : 0);
				}
				this.#lit[i] = Math.max(Math.min(1, level[i]!), this.#lit[i]! * fade);
			}
	}

	// ------------------------------------------------------------ the LEDs in the globe

	#drawLights(dt: number): void {
		const l = this.#layout;
		const { now, leds, time, still, fresh } = this.#world;
		const c: Ctx = this.#lights.getContext("2d")!;
		const { x: ox, y: oy } = this.#origin;
		c.setTransform(1, 0, 0, 1, 0, 0);
		c.clearRect(0, 0, this.#lights.width, this.#lights.height);
		if (!this.#on) return;
		c.setTransform(this.#lightRatio, 0, 0, this.#lightRatio, -ox * this.#lightRatio, -oy * this.#lightRatio);
		c.globalCompositeOperation = "lighter";
		const put = (picture: HTMLCanvasElement, at: { x: number; y: number }, level: number, r: number) => {
			if (level < 0.02) return;
			c.globalAlpha = Math.min(1, level);
			c.drawImage(picture, at.x - r, at.y - r, 2 * r, 2 * r);
		};

		this.#matrix(dt);
		const small = l.ledSize * 2.6;
		for (const [i, at] of l.snow.entries()) put(this.#white, at, this.#lit[this.#places[i]!]!, small);
		const cover = (now.snow_cover / 100) * lerp(0.3, 1, fresh);
		for (const [i, at] of l.roof.entries()) put(this.#white, at, clamp(cover * 1.8 - (i >> 1) * 0.3), small);

		const big = l.ledSize * 3.7;
		const twinkle = still ? 0 : now.twinkle / 100;
		for (const b of l.tree) {
			const wave = 0.5 + 0.5 * Math.sin(time * (1.6 + (b.phase % 1)) + b.phase);
			put(this.#tree[b.chain]!, b, (now.lights / 100) * leds[b.chain]! * (1 - twinkle * wave * wave), big);
		}
		put(this.#warm, l.star, now.star / 100, l.ledSize * 8);
		for (const at of l.windows) put(this.#warm, at, now.windows / 100, l.ledSize * 4.5);

		for (const a of l.aurora) {
			const u = a.at * 6.283;
			const wave = 0.5 + 0.35 * Math.sin(u * 1.3 + time * 0.5 + a.row * 0.8) + 0.25 * Math.sin(u * 3.1 - time * 0.8 + a.row);
			const hue = clamp(0.5 + 0.6 * Math.sin(u * 0.7 - time * 0.23) + a.row * 0.2, 0, 0.999) * 3;
			put(this.#aurora[Math.floor(hue)]!, a, (now.aurora / 100) * clamp(wave), big * 0.95);
		}

		const { wind, smoke } = now;
		for (const s of l.smoke) {
			// The smoke leans with the wind, more the higher it is
			const lean = clamp(1.15 - Math.abs(s.aside - (wind / 100) * 2.2 * s.up));
			const puff = still ? 0.7 : 0.55 + 0.45 * Math.sin(time * 2.4 - s.up * 5.5);
			put(this.#grey, s, (smoke / 100) * lean * puff * (1 - 0.45 * s.up) * 1.15, small);
		}

		if (now.santa) this.#drawSanta(put, big);
		c.globalAlpha = 1;
		c.globalCompositeOperation = "source-over";
	}

	#drawSanta(put: (picture: HTMLCanvasElement, at: { x: number; y: number }, level: number, r: number) => void, size: number): void {
		const { santa } = this.#layout;
		const n = santa.length;
		const t = (this.#world.time - this.#santaAt) / SANTA_FLIGHT;
		const way = (i: number) => santa[this.#santaWay > 0 ? i : n - 1 - i]!;
		if (t > 1) {
			this.#santaAt = this.#world.time + SANTA_PAUSE;
			this.#santaWay = -this.#santaWay;
		}
		// Between two flights the sleigh waits at one end
		if (t < 0 || t > 1 || this.#world.still) return put(this.#tree[0]!, t > 1 ? way(0) : way(0), 0.85, size);
		const head = t * (n + 5);
		for (let i = 0; i < n; i++) {
			const behind = head - i;
			if (behind < 0 || behind > 6) continue;
			put(behind < 1 ? this.#tree[0]! : this.#warm, way(i), behind < 1 ? 1 : 1 - behind / 6, size);
		}
	}
}
