// SPDX-License-Identifier: MIT
// The globe as a simple circuit board (mode "raw"), a debug interface: it shows
// which values come from Linux, as they are, each with the name of its file. Nothing moves; it is
// drawn when a value changes.
//
//   lower canvas   board, print and parts, painted once for each size
//   upper canvas   what is lit: digits, LEDs, the dots of the message

import { ADDRESS, BITS, type Bit, type BoardLayout, type Cell, COLUMNS, DATE, DIGITS, type Digits, QR, ROWS, VERSION, layoutBoard } from "./board-layout.ts";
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
/** The colour code of resistors, as on a ribbon cable: 1 to 9, then 0. */
const RAINBOW = ["#7a4a24", "#d8302c", "#ef7d1a", "#f2cf2a", "#3aa34a", "#2f62c9", "#8a45b5", "#8b9094", "#eceeee", "#26292c"];
/** How long a line on the link is seen. */
const FLASH_MS = 90;
const OFF = { red: "#4a2522", green: "#1f3d29", blue: "#22304f", amber: "#4a3a1e" };

export class Board implements View {
	readonly element = document.createElement("div");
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
	#link = document.createElement("a");
	/** When the LEDs of the link go out. */
	#until = { rx: 0, tx: 0 };

	constructor(world: World) {
		this.#world = world;
		this.element.style.cssText = "position:absolute;inset:0;background:#161b1e";
		for (const canvas of [this.#below, this.#above]) {
			canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%";
			this.element.append(canvas);
		}
		Object.assign(this.#link, { href: `https://${ADDRESS}`, target: "_blank", rel: "noopener", title: ADDRESS });
		this.#link.setAttribute("aria-label", ADDRESS);
		this.#link.style.cssText = "position:absolute;pointer-events:auto;border-radius:6px";
		// Not a grab at the board
		this.#link.addEventListener("pointerdown", (e) => e.stopPropagation());
		this.element.append(this.#link);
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
		// Around the board there is room for the cable and the switch
		const { side } = this.#world;
		const small = Math.min(w, h) < 520;
		const pad = small ? 5 : 12;
		const room = side === "left" ? { left: small ? 20 : 44, top: pad, bottom: 38 } : { left: pad, top: 32, bottom: pad };
		const width = Math.max(1, w - 2 * MARGIN - room.left - pad), height = Math.max(1, h - 2 * MARGIN - room.top - room.bottom);
		const l = (this.#layout = layoutBoard(width, height, side));
		this.#x = MARGIN + room.left + (width - l.w * l.scale) / 2;
		this.#y = MARGIN + room.top + (side === "left" ? (height - l.h * l.scale) / 2 : 0);
		const { style } = this.#link;
		style.left = `${this.#x + l.link.x * l.scale}px`;
		style.top = `${this.#y + l.link.y * l.scale}px`;
		style.width = `${l.link.w * l.scale}px`;
		style.height = `${l.link.h * l.scale}px`;
		const glyphs = (color: "red" | "green") => new Glyphs(l.digit, ratio * l.scale, `rgb(${LIGHT[color]})`, `rgba(${LIGHT[color]},.7)`);
		this.#glyphs = { red: glyphs("red"), green: glyphs("green") };
		paint(this.#context(this.#below), l);
		cable(this.#context(this.#below, false), l, side === "left" ? -this.#x / l.scale : -this.#y / l.scale);
		this.draw();
	}

	/** In the units of the layout. */
	#context(canvas: HTMLCanvasElement, clear = true): Ctx {
		const c = canvas.getContext("2d")!;
		const scale = this.#ratio * this.#layout!.scale;
		c.setTransform(1, 0, 0, 1, 0, 0);
		if (clear) c.clearRect(0, 0, canvas.width, canvas.height);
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

		for (const [i, bit] of BITS.entries()) light(c, l, ledAt(l, i), bit.color, this.#level(bit));
		const now = performance.now();
		if (now < this.#until.rx) light(c, l, l.rx, "green", 1);
		if (now < this.#until.tx) light(c, l, l.tx, "amber", 1);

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
	signal(way: "rx" | "tx"): void {
		this.#until[way] = performance.now() + FLASH_MS;
	}
	/** Not while an LED of the link is on: it has to go out. */
	get settled(): boolean {
		return performance.now() > Math.max(this.#until.rx, this.#until.tx) + 60;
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

	branding(c, l);
	link(c, l);
	if (l.chip) driver(c, l.chip, l.lcd.y);
	if (l.title) {
		print(c, "/sys/class/snowglobe/globe0/", l.title.x, l.title.y - 7, 12.5, true);
		print(c, "values from Linux: red   counted in the page: green", l.title.x, l.title.y + 7, l.about);
	}

	screen(c, l);
	for (const [i, d] of DIGITS.entries()) digits(c, l, i, d);
	for (const [i, bit] of BITS.entries()) {
		const { x, y } = ledAt(l, i);
		const size = l.compact ? 8 : 11;
		led(c, l, { x, y }, bit.color);
		const left = x + size * 1.15;
		// In a narrow cell without the name of the device
		const name = l.cell.w < 112 ? bit.name.replace("globe0:", "") : bit.name;
		print(c, name, left, l.compact ? y + 0.5 : y - 5, name.length > 12 ? l.name * 0.88 : l.name, true, "left");
		if (!l.compact) print(c, bit.about, left, y + 9, l.about, false, "left");
	}
	const b = buttonAt(l);
	const below = l.button.y === l.digits.at(-1)!.y;
	if (below) {
		print(c, "shake", l.button.x, l.button.y + l.name * 0.5, l.name, true);
		if (!l.compact) print(c, "SW1, press", l.button.x, l.button.y + l.name * 1.35 + l.digit * BODY + l.about, l.about);
	} else {
		print(c, "shake", b.x + b.size * 0.85, l.compact ? b.y : b.y - 6, l.name, true, "left");
		if (!l.compact) print(c, "SW1, press", b.x + b.size * 0.85, b.y + 8, l.about, false, "left");
	}
	for (const sx of [-1, 1]) for (const dy of [-0.3, 0.3]) box(c, b.x + sx * b.size * 0.58 - 2.5, b.y + dy * b.size - 1.5, 5, 3, 0.5, "#c3c7ca");
	const plate = c.createLinearGradient(b.x, b.y - b.size / 2, b.x, b.y + b.size / 2);
	plate.addColorStop(0, "#d6dadc");
	plate.addColorStop(1, "#8d9397");
	raised(c, 3, () => box(c, b.x - b.size / 2, b.y - b.size / 2, b.size, b.size, 2, plate));
}

function led(c: Ctx, l: BoardLayout, { x, y }: Cell, color: Bit["color"]): void {
	const size = l.compact ? 8 : 11;
	for (const s of [-1, 1]) box(c, x + s * size * 0.62 - size * 0.2, y - size * 0.4, size * 0.4, size * 0.8, 0.6, GOLD);
	raised(c, 1.2, () => box(c, x - size / 2, y - size / 2, size, size, 1, "#d5d8d4"));
	disc(c, x, y, size * 0.4, OFF[color]);
}

/** Two sides: lines along the rows on this one, down the edge on the other, vias between. */
function traces(c: Ctx, l: BoardLayout): void {
	const lanes = l.compact ? 2 : 3, gap = l.compact ? 2.6 : 5;
	const left = l.compact ? 4 : 12;
	const rows = [...new Set(l.digits.map((d) => d.y))].map((y) => y + l.name * 1.35 + (l.digit * BODY) / 2);
	const plug = l.connector;
	const top = plug.y + plug.h / 2;
	const lane = (k: number) => (k - (lanes - 1) / 2) * gap;
	c.lineJoin = "round";
	c.lineWidth = l.compact ? 1 : 1.7;
	c.strokeStyle = "rgba(4,40,26,.6)";
	c.beginPath();
	for (let k = 0; k < lanes; k++) {
		c.moveTo(left + k * gap, top);
		c.lineTo(left + k * gap, rows.at(-1)! + lane(k));
	}
	c.stroke();
	c.strokeStyle = "#2b8a5c";
	c.beginPath();
	const right = Math.max(...l.digits.map((d) => d.x));
	for (const y of rows) for (let k = 0; k < lanes; k++) {
		c.moveTo(left + k * gap, y + lane(k));
		c.lineTo(right, y + lane(k));
	}
	if (!l.compact) {
		// From the connector to the LEDs of the link and on to the display
		for (const { x, y } of [l.rx, l.tx]) {
			c.moveTo(plug.x + plug.w, y);
			c.lineTo(x, y);
		}
		for (let k = 0; k < lanes; k++) {
			c.moveTo(plug.x + plug.w, top + lane(k));
			c.lineTo(l.lcd.x + 10, top + lane(k));
		}
	}
	c.stroke();
	for (const y of rows) for (let k = 0; k < lanes; k++) {
		disc(c, left + k * gap, y + lane(k), l.compact ? 1.4 : 2.4, GOLD);
		disc(c, left + k * gap, y + lane(k), l.compact ? 0.6 : 1, "#06241a");
	}
}

/** The connector to Linux, and the LEDs that show each line on the link. */
function link(c: Ctx, l: BoardLayout): void {
	const { x, y, w, h, side } = l.connector;
	raised(c, 3, () => box(c, x, y, w, h, 1.5, "#17191b"));
	c.strokeStyle = SILK_DIM;
	c.lineWidth = 1;
	c.strokeRect(x - 2, y - 2, w + 4, h + 4);
	const pins = 5, long = side === "left" ? h : w, wide = side === "left" ? w : h;
	for (let i = 0; i < pins; i++) for (const row of [0.3, 0.7]) {
		const a = ((i + 0.5) * long) / pins, b = row * wide;
		box(c, x + (side === "left" ? b : a) - 1, y + (side === "left" ? a : b) - 1, 2, 2, 0.3, GOLD);
	}
	if (!l.compact) {
		print(c, "J1 Linux", x, y - 9, l.about, true, "left");
		print(c, "vsock 7001", x, y + h + 10, l.about, false, "left");
	}
	for (const [name, at, color, about] of [["rx", l.rx, "green", "from Linux"], ["tx", l.tx, "amber", "to Linux"]] as const) {
		led(c, l, at, color);
		if (l.compact) print(c, name, at.x + 9, at.y + 0.5, l.name, true, "left");
		else {
			print(c, name, at.x + 12, at.y - 1, l.name, true, "left");
			print(c, about, at.x + 31, at.y - 0.5, 9, false, "left");
		}
	}
}

/** A ribbon cable of ten wires from the edge of the pane, where Linux is, to the connector. */
function cable(c: Ctx, l: BoardLayout, from: number): void {
	const { x, y, w, h, side } = l.connector;
	c.save();
	if (side === "top") {
		// The same cable, coming from above
		c.transform(0, 1, 1, 0, 0, 0);
	}
	const [near, mid, wide, deep] = side === "left" ? [x, y + h / 2, h, w] : [y, x + w / 2, w, h];
	const pitch = (wide * 0.94) / RAINBOW.length;
	const end = near + deep * 0.62;
	const bend = l.compact ? 6 : 13;
	const wire = (k: number) => {
		const at = mid + (k - 4.5) * pitch;
		c.beginPath();
		c.moveTo(from - 2, at + bend);
		c.bezierCurveTo(from + (end - from) * 0.45, at + bend, from + (end - from) * 0.4, at, near, at);
		c.lineTo(end, at);
	};
	c.lineCap = "butt";
	raised(c, 5, () => {
		c.strokeStyle = "#1c1f21";
		c.lineWidth = pitch + 0.6;
		for (let k = 0; k < RAINBOW.length; k++) {
			wire(k);
			c.stroke();
		}
	});
	for (const [k, color] of RAINBOW.entries()) {
		wire(k);
		c.strokeStyle = color;
		c.lineWidth = pitch * 0.94;
		c.stroke();
		c.save();
		c.translate(0, -pitch * 0.2);
		wire(k);
		c.strokeStyle = "rgba(255,255,255,.28)";
		c.lineWidth = pitch * 0.2;
		c.stroke();
		c.restore();
	}
	// The plug holds the end of the cable
	raised(c, 3, () => box(c, near + deep * 0.3, mid - wide / 2 + 0.5, deep * 0.5, wide - 1, 1.2, "#2a2e31"));
	box(c, near + deep * 0.34, mid - wide / 2 + 2, deep * 0.12, wide - 4, 0.6, "rgba(255,255,255,.2)");
	c.restore();
}

/** What says whose board it is: the globe, the address, the version, the QR code. */
function branding(c: Ctx, l: BoardLayout): void {
	globe(c, l.logo.x, l.logo.y, l.logo.size);
	const { x, y } = l.brand;
	if (l.compact) {
		print(c, ADDRESS, x, y, 10.5, true, "left");
		print(c, `${VERSION}  ${DATE}`, x, y + 14, 9.5, false, "left");
		return;
	}
	print(c, "SNOWGLOBE", x, y, 24, true, "left");
	print(c, ADDRESS, x, y + 25, 13, true, "left");
	print(c, `${VERSION}   ${DATE}`, x, y + 44, 11, false, "left");
	print(c, "Linux driver + page", x, y + 60, l.about, false, "left");
	const { qr } = l;
	if (!qr) return;
	// Print with the code left out of it; the edge of four modules belongs to it
	// A module is a whole number of pixels, or cameras cannot read it
	const { a, e, f } = c.getTransform();
	const module = Math.max(1, Math.round((qr.size / (QR.length + 8)) * a)) / a;
	const size = module * (QR.length + 8);
	const left = (Math.round((qr.x + qr.size - size) * a + e) - e) / a, top = (Math.round(qr.y * a + f) - f) / a;
	box(c, left, top, size, size, 2, SILK);
	c.fillStyle = "#08321f";
	c.beginPath();
	for (const [row, bits] of QR.entries()) for (let column = 0; column < QR.length; column++)
		if (bits & (1 << (QR.length - 1 - column))) c.rect(left + (column + 4) * module, top + (row + 4) * module, module, module);
	c.fill();
}

/** A snow globe in print. */
function globe(c: Ctx, x: number, y: number, size: number): void {
	const u = size / 100;
	c.save();
	c.translate(x, y);
	c.scale(u, u);
	c.strokeStyle = c.fillStyle = SILK;
	c.lineWidth = size < 50 ? 4.5 : 2.6;
	c.lineJoin = c.lineCap = "round";
	const r = 38, floor = 24;
	c.beginPath();
	c.arc(0, -8, r, Math.PI - Math.asin((floor + 8) / r), Math.asin((floor + 8) / r));
	c.stroke();
	// The foot
	c.beginPath();
	c.moveTo(-27, floor + 2);
	c.lineTo(27, floor + 2);
	c.lineTo(35, 44);
	c.lineTo(-35, 44);
	c.closePath();
	c.fill();
	// Snow on the ground, and a tree
	c.beginPath();
	c.moveTo(-28, floor - 4);
	c.quadraticCurveTo(-12, floor - 13, 2, floor - 7);
	c.quadraticCurveTo(16, floor - 12, 28, floor - 4);
	c.stroke();
	c.beginPath();
	for (const [top, half, bottom] of [[-34, 9, -18], [-25, 13, -6], [-14, 17, 8]] as const) {
		c.moveTo(0, top);
		c.lineTo(half, bottom);
		c.lineTo(-half, bottom);
		c.closePath();
	}
	c.rect(-2.5, 8, 5, 7);
	c.fill();
	if (size >= 50) for (const [fx, fy, f] of [[-24, -14, 2], [-17, -30, 1.6], [20, -28, 2], [26, -10, 1.6], [-27, 4, 1.5], [24, 6, 2]] as const) disc(c, fx, fy, f, SILK);
	else for (const [fx, fy] of [[-22, -18], [21, -22], [25, 0]] as const) disc(c, fx, fy, 3, SILK);
	if (size >= 50) {
		// The name of the board is on the foot
		c.font = `700 11px ${FONT}`;
		c.textAlign = "center";
		c.textBaseline = "middle";
		c.fillStyle = "#0e5437";
		c.fillText("globe0", 0, 35.5);
	}
	c.restore();
}

/** The driver as a chip with its crystal and capacitors. It drives the display below. */
function driver(c: Ctx, { x, y }: Cell, below: number): void {
	c.strokeStyle = "#2b8a5c";
	c.lineWidth = 1.7;
	c.beginPath();
	for (const k of [-1, 0, 1]) {
		c.moveTo(x - 10 + k * 8, y + 20);
		c.lineTo(x - 10 + k * 8, y + 36);
		c.lineTo(x - 10 + k * 5, y + 42);
		c.lineTo(x - 10 + k * 5, below + 4);
	}
	for (const dy of [-6, 6]) {
		c.moveTo(x + 26, y + dy);
		c.lineTo(x + 46, y + dy);
	}
	c.stroke();
	for (let i = 0; i < 6; i++) for (const s of [-1, 1]) box(c, x - 30 + i * 8 - 1.5 + 0, y + s * 19 - 4, 3, 8, 0.5, "#c3c7ca");
	const body = c.createLinearGradient(x - 36, y - 16, x + 26, y + 16);
	body.addColorStop(0, "#363a3e");
	body.addColorStop(1, "#16181b");
	raised(c, 2.5, () => box(c, x - 36, y - 16, 62, 32, 1.5, body));
	disc(c, x - 31, y + 11, 1.6, "#08090b");
	c.font = `400 8px ${FONT}`;
	c.textAlign = "center";
	c.fillStyle = "#bcc3c7";
	c.fillText("snowglobe", x - 5, y - 4);
	c.fillText("driver", x - 5, y + 6);
	print(c, "U1", x - 47, y, 9);
	// Crystal
	const can = c.createLinearGradient(0, y - 12, 0, y + 12);
	can.addColorStop(0, "#e3e7e9");
	can.addColorStop(1, "#848b90");
	raised(c, 2, () => box(c, x + 40, y - 12, 13, 24, 6, can));
	print(c, "Y1", x + 46, y - 20, 9);
	// Capacitors beside the pins of the supply
	for (const [i, name] of ["C1", "C2"].entries()) {
		const at = x - 20 + i * 26;
		box(c, at - 6, y - 34, 12, 6.5, 0.6, GOLD);
		box(c, at - 3.4, y - 34.4, 6.8, 7.3, 0.4, "#a98a64");
		print(c, name, at + 14, y - 30.5, 9);
	}
	for (const [i, name] of ["3V3", "GND"].entries()) {
		disc(c, x + 22 + i * 26, y + 32, 4, GOLD);
		disc(c, x + 22 + i * 26, y + 32, 2.6, "#eacb83");
		print(c, name, x + 22 + i * 26, y + 43, 8.5);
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

function light(c: Ctx, l: BoardLayout, { x, y }: Cell, color: Bit["color"], level: number): void {
	if (level <= 0) return;
	const r = l.compact ? 9 : 14, rgb = LIGHT[color];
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
