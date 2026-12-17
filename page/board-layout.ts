// SPDX-License-Identifier: MIT
// Where the parts of the board are. One part for each file of the driver, of
// the kind that suits its type:
//
//   bit      an LED
//   integer  7-segment digits
//   string   a dot matrix display

import { type Count, LEDS, PARAMS, type Param } from "./link.ts";
import type { Side } from "./view.ts";

export const VERSION = "REV 1.1";
export const DATE = "2026-12";
export const ADDRESS = "mueller-embedded.ch";
/** https:// and the address: QR code 2-Q, a number of 25 bits for each row. */
export const QR = "1fcd47f 1043d41 174ac5d 175775d 1741f5d 1054441 1fd557f 0010100 0c4be68 0e368f9 0044025 09a9979 057da6e 071e0e9 1addd5a 0021e02 1d4e1f3 001f31f 1fcc556 1047f1e 1740df4 1745b20 1751b93 105d44d 1fc64c3"
	.split(" ").map((row) => parseInt(row, 16));

export const COLUMNS = 20;
export const ROWS = 3;

export interface Digits {
	name: Param | Count;
	about: string;
	digits: number;
	/** Comes from the page; the driver counts it and sends it back. */
	fromPage: boolean;
}
export interface Bit {
	name: string;
	about: string;
	color: "red" | "green" | "blue" | "amber";
}

const range = (name: Param) => `${PARAMS[name][0]}..${PARAMS[name][1]}`;
const ABOUT: Partial<Record<Param, string>> = { time_of_day: `minutes, ${range("time_of_day")}`, flake_size: range("flake_size") };

export const DIGITS: readonly Digits[] = [
	...(Object.keys(PARAMS) as Param[]).filter((name) => name !== "santa")
		.map((name) => ({ name, about: ABOUT[name] ?? `${range(name)} %`, digits: 4, fromPage: false })),
	{ name: "shakes", about: "by visitors", digits: 5, fromPage: true },
	{ name: "clicks", about: "by visitors", digits: 5, fromPage: true },
	{ name: "fps", about: "frames per second", digits: 4, fromPage: true },
];
export const BITS: readonly Bit[] = [
	{ name: "enable", about: "0 or 1", color: "green" },
	{ name: "connected", about: "0 or 1", color: "green" },
	{ name: "santa", about: "0 or 1", color: "red" },
	{ name: "mode", about: "on: raw", color: "green" },
	...LEDS.map((color) => ({ name: `globe0:${color}:tree`, about: "LED, 0..255", color })),
];

export interface Cell {
	x: number;
	y: number;
}
export interface Box extends Cell {
	w: number;
	h: number;
}
/** All in units that `scale` turns into CSS pixels. */
export interface BoardLayout {
	scale: number;
	w: number;
	h: number;
	/** Small pane: names only. */
	compact: boolean;
	name: number;
	about: number;
	/** Height of a digit. */
	digit: number;
	/** The cable to Linux ends here. */
	connector: Box & { side: Side };
	/** The LEDs of the link. */
	rx: Cell;
	tx: Cell;
	logo: Cell & { size: number };
	/** Who, where, which version: lines from here down. */
	brand: Cell;
	/** The driver's chip and what belongs to it, if there is room. */
	chip: Cell | undefined;
	qr: (Cell & { size: number }) | undefined;
	/** A click on this opens the address. */
	link: Box;
	title: Cell | undefined;
	lcd: Box & { pitch: number; glass: Cell };
	/** Middle of the top of each cell, as DIGITS and BITS. */
	digits: Cell[];
	bits: Cell[];
	button: Cell;
	cell: { w: number; digit: number; bit: number };
}

const SIZES = {
	full: { cell: 150, digit: 78, bit: 44, name: 12.5, about: 10.5, height: 27, edge: 26, brand: 104, title: 24, gap: 12, pitch: 3.6 },
	compact: { cell: 92, digit: 43, bit: 24, name: 10.5, about: 0, height: 17, edge: 8, brand: 40, title: 0, gap: 5, pitch: 2.7 },
};
/** Names and explanations must stay legible. */
const MIN_SCALE = 0.92;
const MAX_SCALE = 1.7;

export function layoutBoard(width: number, height: number, side: Side): BoardLayout {
	const best = (compact: boolean) => {
		const layouts = [2, 3, 4, 5, 6].map((columns) => place(width, height, columns, compact, side));
		return layouts.reduce((a, b) => (b.scale > a.scale + 0.01 ? b : a));
	};
	// A cable from above is for small panes
	const full = side === "left" ? best(false) : undefined;
	return full && full.scale >= MIN_SCALE ? full : best(true);
}

function place(width: number, height: number, columns: number, compact: boolean, side: Side): BoardLayout {
	const s = compact ? SIZES.compact : SIZES.full;
	// The button goes where a row has room
	const spare = DIGITS.length % columns !== 0;
	const digitRows = Math.ceil(DIGITS.length / columns);
	const bitRows = Math.ceil((BITS.length + (spare ? 0 : 1)) / columns);
	const bezel = compact ? 7 : 14;

	const w0 = Math.max(columns * s.cell + 2 * s.edge, compact ? 0 : 500);
	const inner = w0 - 2 * s.edge;
	// On a large board the connector is beside the display
	const beside = compact ? 0 : 122;
	const pitch = Math.min(s.pitch, (inner - beside - 4 * bezel) / (6 * COLUMNS));
	const lcdW = 6 * COLUMNS * pitch + 4 * bezel, lcdH = 9 * ROWS * pitch + 2 * bezel;
	const lcdAll = s.name * 1.7 + lcdH;
	const h0 = 2 * s.edge + s.brand + lcdAll + s.title + digitRows * s.digit + bitRows * s.bit + 2 * s.gap;
	const scale = Math.max(0.05, Math.min(MAX_SCALE, width / w0, height / h0));

	// What is left over loosens the rows and columns, up to a point
	const w = Math.min(width / scale, w0 * 1.3);
	const h = Math.min(height / scale, h0 * 1.25);
	const cellW = (w - 2 * s.edge) / columns;
	const more = (h - h0) / (digitRows + bitRows + 3);

	let y = s.edge + more * 0.5;
	let connector: BoardLayout["connector"], rx: Cell, tx: Cell, logo: BoardLayout["logo"], brand: Cell, chip: Cell | undefined, qr: BoardLayout["qr"], link: Box;
	const lcdY = y + s.brand + s.name * 1.7;
	const lcdX = compact ? (w - lcdW) / 2 : s.edge + beside + (w - 2 * s.edge - beside - lcdW) / 2;
	if (compact) {
		connector = side === "left" ? { x: 3, y: y - 2, w: 13, h: 34, side } : { x: 12, y: 3, w: 60, h: 13, side };
		const x = side === "left" ? 30 : 84;
		rx = { x, y: y + 6 };
		tx = { x, y: y + 21 };
		logo = { x: x + 54, y: y + 14, size: 34 };
		brand = { x: x + 76, y: y + 7 };
		link = { x: logo.x - 18, y: y - 4, w: 170, h: 36 };
	} else {
		connector = { x: 7, y: lcdY + (lcdH - 84) / 2, w: 24, h: 84, side };
		rx = { x: 52, y: lcdY + lcdH / 2 - 18 };
		tx = { x: 52, y: lcdY + lcdH / 2 + 18 };
		logo = { x: s.edge + 56, y: y + 44, size: 92 };
		brand = { x: s.edge + 114, y: y + 16 };
		qr = { x: w - s.edge - 100, y: y - 4, size: 92 };
		const room = qr.x - brand.x - 180;
		if (room > 120) chip = { x: brand.x + 180 + room / 2, y: y + 40 };
		link = { x: logo.x - 46, y: y - 4, w: 246, h: 96 };
	}
	y += s.brand;
	const lcd = { x: lcdX, y: lcdY, w: lcdW, h: lcdH, pitch, glass: { x: lcdX + (lcdW - 6 * COLUMNS * pitch + pitch) / 2, y: lcdY + bezel + pitch } };
	y += lcdAll + s.gap + more;
	const title = compact ? undefined : { x: w / 2, y: y + 4 };
	y += s.title;
	const at = (i: number, row: number) => ({ x: s.edge + (i % columns + 0.5) * cellW, y: y + Math.floor(i / columns) * row });
	const digits = DIGITS.map((_, i) => at(i, s.digit + more));
	const inDigits = at(DIGITS.length, s.digit + more);
	y += digitRows * (s.digit + more) + s.gap;
	const bits = BITS.map((_, i) => at(i, s.bit + more));
	const button = spare ? inDigits : at(BITS.length, s.bit + more);
	return {
		scale, w, h, compact, name: s.name, about: s.about, digit: s.height, connector, rx, tx, logo, brand, chip, qr, link, title,
		lcd, digits, bits, button, cell: { w: cellW, digit: s.digit, bit: s.bit },
	};
}
