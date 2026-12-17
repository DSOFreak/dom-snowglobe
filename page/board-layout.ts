// SPDX-License-Identifier: MIT
// Where the parts of the board are. One part for each file of the driver, of
// the kind that suits its type:
//
//   bit      an LED
//   integer  7-segment digits
//   string   a dot matrix display

import { type Count, LEDS, PARAMS, type Param } from "./link.ts";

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
	{ name: "shakes", about: "by visitors", digits: 6, fromPage: true },
	{ name: "clicks", about: "by visitors", digits: 6, fromPage: true },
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
	title: Cell;
	lcd: { x: number; y: number; w: number; h: number; pitch: number; glass: Cell };
	/** Middle of the top of each cell, as DIGITS and BITS. */
	digits: Cell[];
	bits: Cell[];
	button: Cell;
	cell: { w: number; digit: number; bit: number };
}

const SIZES = {
	full: { cell: 150, digit: 78, bit: 44, name: 12.5, about: 10.5, height: 27, edge: 26, title: 48, gap: 14, pitch: 3.6 },
	compact: { cell: 112, digit: 46, bit: 27, name: 10.5, about: 0, height: 19, edge: 10, title: 20, gap: 5, pitch: 2.6 },
};
/** Names and explanations must stay legible. */
const MIN_SCALE = 0.92;
const MAX_SCALE = 1.7;

export function layoutBoard(width: number, height: number): BoardLayout {
	const best = (compact: boolean) => {
		const layouts = [2, 3, 4, 5, 6].map((columns) => place(width, height, columns, compact));
		return layouts.reduce((a, b) => (b.scale > a.scale + 0.01 ? b : a));
	};
	const full = best(false);
	return full.scale >= MIN_SCALE ? full : best(true);
}

function place(width: number, height: number, columns: number, compact: boolean): BoardLayout {
	const s = compact ? SIZES.compact : SIZES.full;
	// The button goes where a row has room
	const spare = DIGITS.length % columns !== 0;
	const digitRows = Math.ceil(DIGITS.length / columns);
	const bitRows = Math.ceil((BITS.length + (spare ? 0 : 1)) / columns);
	const bezel = compact ? 7 : 14;

	const w0 = columns * s.cell + 2 * s.edge;
	const pitch = Math.min(s.pitch, (w0 - 2 * s.edge - 4 * bezel) / (6 * COLUMNS));
	const lcdW = 6 * COLUMNS * pitch + 4 * bezel, lcdH = 9 * ROWS * pitch + 2 * bezel;
	const lcdAll = s.name * 1.7 + lcdH;
	const h0 = 2 * s.edge + s.title + lcdAll + digitRows * s.digit + bitRows * s.bit + 2 * s.gap;
	const scale = Math.max(0.05, Math.min(MAX_SCALE, width / w0, height / h0));

	// What is left over loosens the rows and columns, up to a point
	const w = Math.min(width / scale, w0 * 1.3);
	const h = Math.min(height / scale, h0 * 1.25);
	const cellW = (w - 2 * s.edge) / columns;
	const more = (h - h0) / (digitRows + bitRows + 3);

	let y = s.edge;
	const title = { x: w / 2, y: y + (compact ? 5 : 8) };
	y += s.title + more * 0.5;
	const lcd = { x: (w - lcdW) / 2, y: y + s.name * 1.7, w: lcdW, h: lcdH, pitch, glass: { x: (w - 6 * COLUMNS * pitch + pitch) / 2, y: y + s.name * 1.7 + bezel + pitch } };
	y += lcdAll + s.gap + more;
	const at = (i: number, row: number) => ({ x: s.edge + (i % columns + 0.5) * cellW, y: y + Math.floor(i / columns) * row });
	const digits = DIGITS.map((_, i) => at(i, s.digit + more));
	const inDigits = at(DIGITS.length, s.digit + more);
	y += digitRows * (s.digit + more) + s.gap;
	const bits = BITS.map((_, i) => at(i, s.bit + more));
	const button = spare ? { x: inDigits.x, y: inDigits.y } : at(BITS.length, s.bit + more);
	return {
		scale, w, h, compact, name: s.name, about: s.about, digit: s.height, title, lcd, digits, bits, button,
		cell: { w: cellW, digit: s.digit, bit: s.bit },
	};
}
