// SPDX-License-Identifier: MIT
// The globe as a simple circuit board (mode "raw"), a debug interface: it shows
// which values come from Linux, as they are, each with the name of its file. Nothing moves; it is
// drawn when a value changes.
//
//   lower canvas   board, print and parts, painted once for each size
//   upper canvas   what is lit: digits, LEDs, the dots of the message

import { BITS, type Bit, type BoardLayout, type Cell, DIGITS, type Digits, ROWS, COLUMNS, layoutBoard } from "./board-layout.ts";
import { dots, wrap } from "./dots.ts";
import { LEDS, PARAMS, type Param } from "./link.ts";
import { BODY, Glyphs, PITCH, encodeNumber, unlit } from "./segments.ts";
import { MARGIN, type View, type World } from "./view.ts";

type Ctx = CanvasRenderingContext2D;

const MAX_PIXELS = 3.6e6;
const SILK = "#eef2f2";
const SILK_DIM = "rgba(228,236,236,.84)";
const GOLD = "#d8b25c";
const FONT = 'ui-monospace,"Cascadia Mono","SF Mono",Menlo,Consolas,"DejaVu Sans Mono","Liberation Mono",monospace';
const LIGHT = { red: "255,64,48", green: "72,240,110", blue: "80,140,255", amber: "255,176,50" };
const OFF = { red: "#4a2522", green: "#1f3d29", blue: "#22304f", amber: "#4a3a1e" };

export class Board implements View {
	readonly element = document.createElement("div");
	readonly settled = true;
	readonly animated = false;
	#world: World;
	#below = document.createElement("canvas");
	#above = document.createElement("canvas");
	#layout: BoardLayout | undefined;
	#ratio = 1;
	/** The corner of the board in the element. */
	#x = 0;
	#y = 0;
	#glyphs!: { red: Glyphs; green: Glyphs };
	#pressed = false;

	constructor(world: World) {
		this.#world = world;
		this.element.style.cssText = "position:absolute;inset:0;background:#161b1e";
		for (const canvas of [this.#below, this.#above]) {
			canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%";
			this.element.append(canvas);
		}
	}

	describe(message: string): string {
		return `A circuit board that shows the values of the snow globe. Message: ${message}`;
	}

	resize(w: number, h: number): void {
		const ratio = (this.#ratio = Math.min(this.#world.dpr, Math.sqrt(MAX_PIXELS / (w * h))));
		for (const canvas of [this.#below, this.#above]) {
			canvas.width = Math.max(1, Math.floor(w * ratio));
			canvas.height = Math.max(1, Math.floor(h * ratio));
		}
		const pad = Math.min(w, h) < 460 ? 5 : 12;
		const l = (this.#layout = layoutBoard(Math.max(1, w - 2 * MARGIN - 2 * pad), Math.max(1, h - 2 * MARGIN - 2 * pad)));
		this.#x = (w - l.w * l.scale) / 2;
		this.#y = (h - l.h * l.scale) / 2;
		const glyphs = (color: "red" | "green") => new Glyphs(l.digit, ratio * l.scale, `rgb(${LIGHT[color]})`, `rgba(${LIGHT[color]},.7)`);
		this.#glyphs = { red: glyphs("red"), green: glyphs("green") };
		paint(this.#context(this.#below), l);
		this.draw();
	}

	/** In the units of the layout. */
	#context(canvas: HTMLCanvasElement): Ctx {
		const c = canvas.getContext("2d")!;
		const scale = this.#ratio * this.#layout!.scale;
		c.setTransform(1, 0, 0, 1, 0, 0);
		c.clearRect(0, 0, canvas.width, canvas.height);
		c.setTransform(scale, 0, 0, scale, this.#x * this.#ratio, this.#y * this.#ratio);
		return c;
	}

	draw(): boolean {
		const l = this.#layout;
		if (!l) return true;
		const { state } = this.#world;
		const c = this.#context(this.#above);

		for (const [i, d] of DIGITS.entries()) {
			const value = d.name in PARAMS ? state.values[d.name as Param] : state.counts[d.name as "fps"];
			const { x, y } = digitsAt(l, i);
			for (const [k, mask] of encodeNumber(value, d.digits).entries())
				this.#glyphs[d.fromPage ? "green" : "red"].draw(c, x + k * PITCH * l.digit, y, mask);
		}

		for (const [i, bit] of BITS.entries()) light(c, l, i, bit, this.#level(bit));

		const { glass, pitch } = l.lcd;
		c.fillStyle = "#17240c";
		c.beginPath();
		for (const [row, chars] of wrap(state.message, COLUMNS, ROWS).entries())
			for (const [column, char] of chars.entries())
				for (const [dx, bits] of dots(char).entries())
					for (let dy = 0; dy < 7; dy++)
						if (bits & (1 << dy)) c.rect(glass.x + (column * 6 + dx) * pitch, glass.y + (row * 9 + dy) * pitch, pitch * 0.88, pitch * 0.88);
		c.fill();

		const b = buttonAt(l);
		cap(c, b.x, b.y, b.size, this.#pressed);
		return true;
	}

	/** Brightness of an LED, 0..1. */
	#level(bit: Bit): number {
		const { state } = this.#world;
		if (bit.name === "santa") return state.values.santa;
		const chain = BITS.indexOf(bit) - (BITS.length - LEDS.length);
		if (chain >= 0) return state.leds[chain]! / 255;
		// While there is a board, the globe is on, connected, and in this mode
		return 1;
	}

	button(x: number, y: number): boolean {
		if (!this.#layout) return false;
		const b = buttonAt(this.#layout), { scale } = this.#layout;
		return Math.max(Math.abs((x - this.#x) / scale - b.x), Math.abs((y - this.#y) / scale - b.y)) <= b.size * 0.65;
	}
	press(down: boolean): void {
		this.#pressed = down;
	}
	shake(): void {}
	push(): void {}
	santa(): void {}
	off(): void {}
}

// ------------------------------------------------------------ places

/** The middle of the first digit. */
function digitsAt(l: BoardLayout, i: number): Cell {
	const { x, y } = l.digits[i]!;
	return { x: x - ((DIGITS[i]!.digits - 1) * PITCH * l.digit) / 2, y: y + l.name * 1.35 + (l.digit * BODY) / 2 };
}
function ledAt(l: BoardLayout, i: number): Cell {
	const { x, y } = l.bits[i]!;
	return { x: x - l.cell.w / 2 + (l.compact ? 9 : 20), y: y + l.cell.bit * (l.compact ? 0.5 : 0.4) };
}
function buttonAt(l: BoardLayout): Cell & { size: number } {
	const size = l.compact ? 19 : 32;
	// In a row of digits it stands where those stand
	const low = l.button.y === l.digits.at(-1)!.y;
	if (low) return { x: l.button.x, y: l.button.y + l.name * 1.35 + (l.digit * BODY) / 2, size };
	return { x: l.button.x - l.cell.w / 2 + size * 0.8 + (l.compact ? 0 : 4), y: l.button.y + l.cell.bit * (l.compact ? 0.5 : 0.45), size };
}

// ------------------------------------------------------------ painting

function box(c: Ctx, x: number, y: number, w: number, h: number, r: number, fill: string | CanvasGradient): void {
	c.beginPath();
	c.roundRect(x, y, w, h, r);
	c.fillStyle = fill;
	c.fill();
}
function disc(c: Ctx, x: number, y: number, r: number, fill: string | CanvasGradient): void {
	c.beginPath();
	c.arc(x, y, r, 0, 7);
	c.fillStyle = fill;
	c.fill();
}
/** The shadow of a part that stands `height` over the board. */
function raised(c: Ctx, height: number, draw: () => void): void {
	const { a } = c.getTransform();
	c.save();
	c.shadowColor = "rgba(0,10,8,.55)";
	c.shadowBlur = height * 1.5 * a;
	c.shadowOffsetX = c.shadowOffsetY = height * 0.7 * a;
	draw();
	c.restore();
}
function print(c: Ctx, text: string, x: number, y: number, size: number, bold = false, align: CanvasTextAlign = "center"): void {
	c.font = `${bold ? 700 : 400} ${size}px ${FONT}`;
	c.textAlign = align;
	c.textBaseline = "middle";
	c.fillStyle = bold ? SILK : SILK_DIM;
	c.fillText(text, x, y);
}

/** Everything that does not change, switched off. */
function paint(c: Ctx, l: BoardLayout): void {
	const round = l.compact ? 6 : 12;
	raised(c, 8, () => box(c, 0, 0, l.w, l.h, round, "#a39a62"));
	const mask = c.createLinearGradient(0, 0, l.w * 0.6, l.h);
	mask.addColorStop(0, "#12603f");
	mask.addColorStop(1, "#0b472f");
	box(c, 1.2, 1.2, l.w - 2.4, l.h - 2.4, round - 1, mask);
	traces(c, l);
	if (!l.compact) for (const x of [17, l.w - 17]) for (const y of [17, l.h - 17]) hole(c, x, y);

	print(c, "/sys/class/snowglobe/globe0/", l.title.x, l.title.y, l.compact ? 10.5 : 14, true);
	if (!l.compact) print(c, "debug: values from Linux (red), counted in the page (green)", l.title.x, l.title.y + 19, l.about);

	screen(c, l);
	for (const [i, d] of DIGITS.entries()) digits(c, l, i, d);
	for (const [i, bit] of BITS.entries()) {
		const { x, y } = ledAt(l, i);
		const size = l.compact ? 8 : 11;
		for (const s of [-1, 1]) box(c, x + s * size * 0.62 - size * 0.2, y - size * 0.4, size * 0.4, size * 0.8, 0.6, GOLD);
		raised(c, 1.2, () => box(c, x - size / 2, y - size / 2, size, size, 1, "#d5d8d4"));
		disc(c, x, y, size * 0.4, OFF[bit.color]);
		const left = x + size * 1.15;
		print(c, bit.name, left, l.compact ? y + 0.5 : y - 5, bit.name.length > 12 ? l.name * 0.88 : l.name, true, "left");
		if (!l.compact) print(c, bit.about, left, y + 9, l.about, false, "left");
	}
	const b = buttonAt(l);
	const below = l.button.y === l.digits.at(-1)!.y;
	if (below) {
		print(c, "shake", l.button.x, l.button.y + l.name * 0.5, l.name, true);
		if (!l.compact) print(c, "press", l.button.x, l.button.y + l.name * 1.35 + l.digit * BODY + l.about, l.about);
	} else {
		print(c, "shake", b.x + b.size * 0.85, l.compact ? b.y : b.y - 6, l.name, true, "left");
		if (!l.compact) print(c, "press", b.x + b.size * 0.85, b.y + 8, l.about, false, "left");
	}
	for (const sx of [-1, 1]) for (const dy of [-0.3, 0.3]) box(c, b.x + sx * b.size * 0.58 - 2.5, b.y + dy * b.size - 1.5, 5, 3, 0.5, "#c3c7ca");
	const plate = c.createLinearGradient(b.x, b.y - b.size / 2, b.x, b.y + b.size / 2);
	plate.addColorStop(0, "#d6dadc");
	plate.addColorStop(1, "#8d9397");
	raised(c, 3, () => box(c, b.x - b.size / 2, b.y - b.size / 2, b.size, b.size, 2, plate));
}

/** Two sides: lines along the rows on this one, down the edge on the other, vias between. */
function traces(c: Ctx, l: BoardLayout): void {
	const lanes = l.compact ? 2 : 3, gap = l.compact ? 2.6 : 5;
	const left = l.compact ? 4 : 12;
	const rows = [...new Set(l.digits.map((d) => d.y))].map((y) => y + l.name * 1.35 + (l.digit * BODY) / 2);
	const top = l.lcd.y + l.lcd.h / 2;
	const lane = (k: number) => (k - (lanes - 1) / 2) * gap;
	c.lineJoin = "round";
	c.lineWidth = l.compact ? 1 : 1.7;
	c.strokeStyle = "rgba(4,40,26,.6)";
	c.beginPath();
	for (let k = 0; k < lanes; k++) {
		c.moveTo(left + k * gap, top + lane(k));
		c.lineTo(left + k * gap, rows.at(-1)! + lane(k));
	}
	c.stroke();
	c.strokeStyle = "#2b8a5c";
	c.beginPath();
	for (const [i, y] of [top, ...rows].entries())
		for (let k = 0; k < lanes; k++) {
			c.moveTo(left + k * gap, y + lane(k));
			c.lineTo(i ? l.digits.filter((d) => d.y === l.digits[0]!.y).at(-1)!.x : l.lcd.x + 10, y + lane(k));
		}
	c.stroke();
	for (const y of [top, ...rows]) for (let k = 0; k < lanes; k++) {
		disc(c, left + k * gap, y + lane(k), l.compact ? 1.4 : 2.4, GOLD);
		disc(c, left + k * gap, y + lane(k), l.compact ? 0.6 : 1, "#06241a");
	}
}

function hole(c: Ctx, x: number, y: number): void {
	disc(c, x, y, 10, GOLD);
	disc(c, x, y, 5.6, "#161b1e");
}

function digits(c: Ctx, l: BoardLayout, i: number, d: Digits): void {
	const { x, y } = l.digits[i]!;
	const first = digitsAt(l, i);
	const w = (d.digits + 0.25) * PITCH * l.digit, h = l.digit * BODY;
	print(c, d.name, x, y + l.name * 0.5, l.name, true);
	raised(c, 3, () => box(c, x - w / 2, first.y - h / 2, w, h, 2, "#101214"));
	c.fillStyle = d.fromPage ? "#17251c" : "#2b171a";
	for (let k = 0; k < d.digits; k++) unlit(c, first.x + k * PITCH * l.digit, first.y, l.digit);
	if (!l.compact) print(c, d.about, x, first.y + h / 2 + l.about * 0.95, l.about);
}

/** The display of the message, with all dots off. */
function screen(c: Ctx, l: BoardLayout): void {
	const { x, y, w, h, pitch, glass } = l.lcd;
	const text = y - l.name * 0.8;
	print(c, "message", x, text, l.name, true, "left");
	print(c, "string, 60 bytes", x + w, text, l.compact ? 9.5 : l.about, false, "right");
	raised(c, 5, () => box(c, x, y, w, h, 3, "#1b1e20"));
	const edge = l.compact ? 4 : 8;
	const light = c.createLinearGradient(x, y, x, y + h);
	light.addColorStop(0, "#b4d046");
	light.addColorStop(1, "#9cbc34");
	box(c, x + edge, y + edge, w - 2 * edge, h - 2 * edge, 2, light);
	c.fillStyle = "rgba(60,84,16,.13)";
	c.beginPath();
	for (let row = 0; row < ROWS; row++) for (let column = 0; column < COLUMNS; column++)
		for (let dx = 0; dx < 5; dx++) for (let dy = 0; dy < 7; dy++)
			c.rect(glass.x + (column * 6 + dx) * pitch, glass.y + (row * 9 + dy) * pitch, pitch * 0.88, pitch * 0.88);
	c.fill();
}

function light(c: Ctx, l: BoardLayout, i: number, bit: Bit, level: number): void {
	if (level <= 0) return;
	const { x, y } = ledAt(l, i);
	const r = l.compact ? 9 : 14, rgb = LIGHT[bit.color];
	// The eye sees half the current as more than half the light
	const seen = level ** 0.6;
	const glow = c.createRadialGradient(x, y, 0, x, y, r);
	glow.addColorStop(0, `rgba(${rgb},${0.75 * seen})`);
	glow.addColorStop(0.35, `rgba(${rgb},${0.35 * seen})`);
	glow.addColorStop(1, `rgba(${rgb},0)`);
	disc(c, x, y, r, glow);
	disc(c, x, y, l.compact ? 3.2 : 4.4, `rgba(${rgb},${seen})`);
	disc(c, x, y, l.compact ? 1.5 : 2.2, `rgba(255,255,255,${0.7 * seen})`);
}

/** The plunger of the button. */
function cap(c: Ctx, x: number, y: number, size: number, pressed: boolean): void {
	const r = size * 0.31;
	const top = c.createRadialGradient(x - r * 0.4, y - r * 0.5, 0, x, y, r);
	top.addColorStop(0, pressed ? "#34383b" : "#5a6064");
	top.addColorStop(1, pressed ? "#15171a" : "#22262a");
	if (pressed) disc(c, x, y, r * 0.92, top);
	else raised(c, 2.5, () => disc(c, x, y, r, top));
}
