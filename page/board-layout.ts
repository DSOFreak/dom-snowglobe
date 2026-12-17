// SPDX-License-Identifier: MIT
// Where the parts of the circuit board lie, what is printed beside them, and
// how they are connected. Everything that shows a value has the name of its
// file in /sys/class/snowglobe/globe0 printed beside it; on a small board that
// print stays and the decoration goes.

import { clamp, lerp } from "./palette.ts";
import { Router, type Routes } from "./router.ts";
import { BODY, PITCH } from "./segments.ts";
import { MARGIN } from "./view.ts";

export interface Rect {
	x: number;
	y: number;
	w: number;
	h: number;
}
export interface Label {
	text: string;
	x: number;
	y: number;
	size: number;
	align: "left" | "center" | "right";
	/** Names of files are bold; everything else explains. */
	bold: boolean;
}
/** A 7-segment display. `x`, `y` is the middle of its first digit. */
export interface Display {
	name: string;
	x: number;
	y: number;
	/** Height of a digit. */
	h: number;
	digits: number;
	body: Rect;
}
export interface Led {
	x: number;
	y: number;
}
export type PartKind =
	| "resistor" | "capacitor" | "led" | "led5050" | "qfp" | "soic" | "crystal" | "connector" | "header" | "switch" | "electrolytic" | "testpoint";
export interface Part {
	kind: PartKind;
	/** The middle. */
	x: number;
	y: number;
	w: number;
	h: number;
	/** Upright instead of lying. */
	upright?: boolean;
	ref?: string;
	mark?: string;
	tint?: string;
}

export interface BoardLayout {
	w: number;
	h: number;
	/** The board within the canvas. */
	board: Rect;
	holes: Led[];
	/** The globe. */
	cx: number;
	cy: number;
	r: number;
	font: number;
	ledSize: number;
	parts: Part[];
	labels: Label[];
	displays: Display[];
	/** Lines of the silkscreen. */
	print: [x: number, y: number][][];
	/** Gold traces that are the tree. */
	gold: [x: number, y: number][][];
	matrix: { rows: number[]; columns: number[]; pitch: number };
	routes: Routes;
	trace: number;

	snow: Led[];
	roof: Led[];
	tree: (Led & { chain: number; phase: number })[];
	star: Led;
	aurora: (Led & { at: number; row: number })[];
	santa: Led[];
	windows: Led[];
	smoke: (Led & { up: number; aside: number })[];
	status: Record<"enable" | "connected" | "rx" | "tx", Led>;
	chains: Led[];
	button: Led & { size: number };
}

/** Where the snow lies, at most: in radii below the middle, for each place across. */
export const groundLine = (u: number): number => 0.6 + 0.035 * Math.sin(u * 4.2 + 0.6) + 0.02 * Math.sin(u * 9);

const DISPLAYS: Record<string, { digits: number; range: string }> = {
	time_of_day: { digits: 4, range: "0..1439 min" },
	wind: { digits: 4, range: "-100..100 %" },
	snow: { digits: 3, range: "0..100 %" },
	speed: { digits: 3, range: "0..400 %" },
	flake_size: { digits: 2, range: "1..10" },
	shakes: { digits: 4, range: "by visitors" },
	clicks: { digits: 4, range: "by visitors" },
	fps: { digits: 2, range: "frames/s" },
};

interface Item {
	names: string[];
	digits: number;
	w: number;
}

export function layoutBoard(w: number, h: number, advance: number): BoardLayout {
	const paneW = w - 2 * MARGIN, paneH = h - 2 * MARGIN;
	const small = paneW < 520 || paneH < 560;
	const inset = small ? 5 : 11;
	const board: Rect = { x: MARGIN + inset, y: MARGIN + inset, w: paneW - 2 * inset, h: paneH - 2 * inset };
	const font = small ? 10 : clamp(Math.min(board.w / 57, board.h / 60), 11, 16);
	const width = (text: string, size = font) => text.length * advance * size;
	const right = board.x + board.w, bottom = board.y + board.h;
	// The page shows a line of text over the top of the pane
	const top = board.y + (paneH > 420 ? (small ? 40 : 46) : paneH > 340 ? 26 : 8);
	const pad = small ? 6 : 14;

	const labels: Label[] = [];
	const parts: Part[] = [];
	const displays: Display[] = [];
	const print: [number, number][][] = [];
	const label = (text: string, x: number, y: number, align: Label["align"] = "left", bold = true, size = font) => void labels.push({ text, x, y, size, align, bold });

	// ------------------------------------------------------------ the displays

	const landscape = board.w > board.h * 1.12;
	const footer = font + (small ? 7 : 12);
	const gap = small ? 8 : 16;
	const line = font * 1.25;
	/** Print stands clear of the outline around a display. */
	const above = font * 0.5, below = line * 1.7;

	/** Put items in rows; undefined if they are higher than the space. */
	function pack(items: Item[], space: number, digit: number, ranges: boolean) {
		// The names of the light chains stand under their LEDs
		const rowHeight = line + Math.max(digit * BODY + (ranges ? line + 2 : 0), font * 2.6 + 4) + (small ? 5 : 11);
		const fill = (most: number) => {
			const rows: Item[][] = [[]];
			let used = 0;
			for (const item of items) {
				if (used && used + gap + item.w > most) {
					rows.push([]);
					used = 0;
				}
				used += (used ? gap : 0) + item.w;
				rows.at(-1)!.push(item);
			}
			return rows;
		};
		let rows = fill(space);
		// As few rows as possible, but all about as long
		for (let most = space; most > space * 0.4; most -= 6) {
			const even = fill(most);
			if (even.length > rows.length) break;
			rows = even;
		}
		return { rows, rowHeight, height: rows.length * rowHeight };
	}
	const itemsFor = (digit: number, ranges: boolean): Item[] => [
		...Object.entries(DISPLAYS).map(([name, d]) => ({
			names: [name],
			digits: d.digits,
			w: Math.max(d.digits * PITCH * digit + (name === "time_of_day" ? 0.3 * digit : 0) + digit * 0.22, width(name), ranges ? width(d.range) : 0),
		})),
		{ names: ["red", "green", "blue", "amber"], digits: 0, w: width("red green blue amber ") + 4 },
	];
	const messageHeight = (digit: number, ranges: boolean) => line + digit * BODY + (small ? 5 : 11) + (ranges ? 0 : 0);

	let digit = 0, ranges = true, r = 0;
	let globe: Rect, panel: Rect;
	let packed!: ReturnType<typeof pack>;
	const smallest = 13;
	if (landscape) {
		const side = Math.min(bottom - footer - top - messageHeight(clamp(board.h / 21, 16, 34), true), board.w * (small ? 0.48 : 0.6));
		const wide = clamp(board.w * 0.55, side, side * 1.3);
		globe = { x: board.x + pad / 2, y: top, w: wide, h: side };
		panel = { x: globe.x + wide + pad, y: board.y + pad * 1.5, w: right - pad - (globe.x + wide + pad), h: bottom - footer - board.y - pad * 1.5 };
		digit = Math.min(110, board.h / 9);
	} else {
		const room = bottom - footer - top;
		const least = pack(itemsFor(16, false), board.w - 2 * pad, 16, false).height + messageHeight(16, false);
		const side = Math.max(60, Math.min(board.w - pad, room * (board.h > board.w * 1.6 ? 0.6 : 0.7), room - least));
		globe = { x: board.x, y: top, w: board.w, h: side };
		panel = { x: board.x + pad, y: top + side, w: board.w - 2 * pad, h: bottom - footer - top - side };
		digit = Math.min(44, board.w / 12);
	}
	for (;; digit -= 1) {
		// Smaller digits first, then without the ranges
		if (digit < (ranges ? 19 : smallest)) {
			if (!ranges) break;
			ranges = false;
			digit = Math.min(26, board.w / 14);
		}
		packed = pack(itemsFor(digit, ranges), panel.w, digit, ranges);
		if (packed.height + (landscape ? 0 : messageHeight(digit, ranges)) <= panel.h) break;
	}
	r = Math.max(4, Math.min(globe.w, globe.h) / 2 - (small ? 5 : 9));
	if (!landscape) {
		// What is left over goes to the globe first, and to the corners around it
		const spare = panel.h - packed.height - messageHeight(digit, ranges);
		const grow = clamp(Math.min(spare, board.w * 1.22 - globe.h), 0, Math.max(0, spare));
		globe.h += grow;
		panel.y += grow;
		panel.h -= grow;
		r = Math.max(4, Math.min(globe.w, globe.h) / 2 - (small ? 5 : 9));
	}
	const cx = globe.x + globe.w / 2, cy = globe.y + globe.h / 2;

	function display(name: string, x: number, y: number, digits: number, size: number): Display {
		const pitch = PITCH * size;
		const extra = name === "time_of_day" ? 0.3 * size : 0;
		const body = { x, y, w: digits * pitch + extra + size * 0.22, h: size * BODY };
		const d = { name, x: x + size * 0.11 + pitch / 2, y: y + body.h / 2, h: size, digits, body };
		displays.push(d);
		return d;
	}

	const chains: Led[] = [];
	const ledSize = small ? 4 : clamp(r / 54, 4, 6);
	{
		const spare = Math.max(0, panel.h - packed.height - (landscape ? 0 : messageHeight(digit, ranges)));
		const extra = spare / (packed.rows.length + (landscape ? 0 : 1));
		let y = panel.y + (landscape ? extra * 0.5 : 0);
		const message = landscape ? { x: globe.x + pad / 2, y: globe.y + globe.h, w: globe.w - pad, digit: clamp(board.h / 21, 14, 34) } : { x: panel.x, y, w: panel.w, digit: Math.min(digit, panel.w / (15 * PITCH + 0.5)) };
		const count = clamp(Math.floor((message.w - (small ? 0 : 20) - message.digit * 0.22) / (message.digit * PITCH)), 4, 24);
		const bodyWidth = count * PITCH * message.digit + message.digit * 0.22;
		const x = message.x + (message.w - bodyWidth) / 2;
		label("message", x, message.y + above + (small ? 0 : 2));
		const hint = ranges || width("message max 60 bytes ") < bodyWidth ? "max 60 bytes" : "";
		if (hint) label(hint, x + bodyWidth, message.y + above + (small ? 0 : 2), "right", false);
		const d = display("message", x, message.y + line, count, message.digit).body;
		if (!small) {
			// The foot of the globe
			const out = 9;
			const x0 = Math.max(board.x + 6, d.x - out), x1 = Math.min(right - 6, d.x + d.w + out);
			const up = cy + (r + 9) * 0.93, half = (r + 9) * 0.37, shoulder = message.y - 1;
			print.push([[cx - half, up], [cx - half - (shoulder - up), shoulder], [x0, shoulder], [x0, d.y + d.h + 6], [x1, d.y + d.h + 6], [x1, shoulder], [cx + half + (shoulder - up), shoulder], [cx + half, up]]);
		}
		if (!landscape) y += messageHeight(digit, ranges) + extra;
		for (const row of packed.rows) {
			const used = row.reduce((sum, i) => sum + i.w, 0);
			const between = row.length > 1 ? Math.min((panel.w - used) / (row.length - 1), gap * 3.2) : 0;
			let x = panel.x + (panel.w - used - between * (row.length - 1)) / 2;
			for (const item of row) {
				const middle = x + item.w / 2;
				if (item.digits) {
					const name = item.names[0]!;
					const body = display(name, 0, y + line, item.digits, digit);
					const shift = middle - body.body.w / 2;
					body.x += shift;
					body.body.x += shift;
					label(name, middle, y + above, "center");
					if (ranges) label(DISPLAYS[name]!.range, middle, y + below + digit * BODY, "center", false);
				} else {
					// Four light chains, each with its LED
					label(width("leds/globe0:*:tree") <= item.w + gap ? "leds/globe0:*:tree" : "leds/*:tree", middle, y + above, "center");
					const step = item.w / 4;
					const ledY = y + line + Math.min(digit * 0.5, font * 1.1);
					for (const [i, name] of item.names.entries()) {
						const lx = x + step * (i + 0.5);
						chains.push({ x: lx, y: ledY });
						label(name, lx, ledY + ledSize + font * 0.95, "center", false);
					}
					if (ranges) label("0..255 or trigger", middle, ledY + ledSize + font * 2.3, "center", false);
				}
				x += item.w + between;
			}
			y += packed.rowHeight + extra;
		}
	}

	// ------------------------------------------------------------ the globe

	const tiny = r < 95;
	const at = (u: number, v: number): Led => ({ x: cx + u * r, y: cy + v * r });
	const wide = r > 205;
	const named = (text: string, range: string, u: number, v: number, align: Label["align"]) => {
		const p = at(u, v);
		const full = wide ? `${text} ${range}` : text;
		const x = align === "left" ? p.x : align === "right" ? p.x - width(full) : p.x - width(full) / 2;
		label(text, x, p.y);
		if (wide) label(range, x + width(`${text} `), p.y, "left", false);
		inside.push({ x: x - 3, y: p.y - font * 0.7, w: width(full) + 6, h: font * 1.4 });
	};
	/** Print and parts in the globe, where no LED of the snow can be. */
	const inside: Rect[] = [];

	// The tree: the trunk and its branches are traces
	const trunk = -0.12;
	const gold: [number, number][][] = [];
	const tree: BoardLayout["tree"] = [];
	const tiers = tiny ? 5 : 7;
	const step = clamp(r * 0.088, 11, 24);
	let chain = 0;
	for (let k = 0; k < tiers; k++) {
		const v = lerp(-0.4, 0.34, k / (tiers - 1));
		const reach = lerp(0.1, 0.42, k / (tiers - 1));
		const drop = Math.min(0.09, reach * 0.6);
		for (const side of [-1, 1]) {
			const a = at(trunk, v), b = at(trunk + side * drop, v + drop), c = at(trunk + side * reach, v + drop);
			gold.push([[a.x, a.y], [b.x, b.y], [c.x, c.y]]);
			const length = Math.abs(c.x - a.x);
			const n = Math.max(1, Math.round(length / step));
			for (let i = 0; i < n; i++) {
				const d = length * ((i + 1) / n);
				const x = a.x + side * d;
				tree.push({ x, y: a.y + Math.min(d, drop * r), chain: chain % 4, phase: (chain * 2.4) % 6.283 });
				chain += 3;
			}
			chain += 1;
		}
	}
	const pot = { ...at(trunk, 0.555), w: Math.max(26, r * 0.2), h: Math.max(14, r * 0.1) };
	const wires = tiny ? 2 : 4;
	for (let i = 0; i < wires; i++) {
		const x = pot.x + (i - (wires - 1) / 2) * (small ? 2.6 : 3.4);
		const a = at(trunk, -0.43 + Math.abs(i - (wires - 1) / 2) * 0.04);
		gold.push([[x, a.y], [x, pot.y - pot.h / 2 - 2]]);
	}
	const star = at(trunk, -0.5);
	parts.push({ kind: "soic", ...pot, ref: small ? "" : "U3", mark: "tree", upright: false });
	parts.push({ kind: "led5050", ...star, w: ledSize * 2, h: ledSize * 2 });
	const tints = ["#8f5a55", "#587f62", "#566f96", "#94805a"];
	for (const l of tree) parts.push({ kind: "led", x: l.x, y: l.y, w: ledSize * 1.7, h: ledSize, tint: tints[l.chain]! });
	named("star", "0..100", trunk + 0.09, -0.505, "left");
	if (!tiny) {
		named("lights", "0..100", -0.91, wide ? 0.2 : 0.06, "left");
		named("twinkle", "0..100", -0.91, (wide ? 0.2 : 0.06) + (font * 1.4) / r, "left");
	}

	// The house is printed; its windows, chimney smoke and the snow on it are LEDs
	const house = 0.55;
	const corner = (u: number, v: number): [number, number] => [at(house + u, v).x, at(house + u, v).y];
	const floor = 0.56, eaves = 0.28, ridge = 0.08;
	print.push([corner(-0.19, eaves), corner(-0.19, floor), corner(0.19, floor), corner(0.19, eaves)]);
	print.push([corner(-0.25, eaves + 0.03), corner(0, ridge), corner(0.25, eaves + 0.03)]);
	print.push([corner(0.07, ridge + 0.056), corner(0.07, 0.02), corner(0.15, 0.02), corner(0.15, ridge + 0.12)]);
	print.push([corner(-0.035, floor), corner(-0.035, 0.46), corner(0.035, 0.46), corner(0.035, floor)]);
	const windows = [-0.11, 0.11].map((u) => at(house + u, 0.39));
	for (const l of windows) parts.push({ kind: "led5050", ...l, w: Math.max(7, r * 0.055), h: Math.max(7, r * 0.055) });
	const roof: Led[] = [];
	for (let i = 1; i <= 3; i++) for (const side of [-1, 1]) roof.push(at(house + side * i * 0.07, ridge - 0.035 + i * 0.065));
	const smoke: BoardLayout["smoke"] = [];
	for (let row = 0; row < 5; row++)
		for (const aside of [-1, 0, 1]) {
			if (row === 0 && aside) continue;
			smoke.push({ ...at(house + 0.11 + aside * (0.05 + row * 0.012), -0.045 - row * 0.062), up: row / 4, aside });
		}
	for (const l of [...roof, ...smoke]) parts.push({ kind: "led", ...l, w: ledSize * 1.7, h: ledSize });
	named("windows", "0..100", house, floor + (font * 0.9) / r, "center");
	named("smoke", "0..100", house + 0.11 - 0.14, -0.1, "right");

	// Two arcs under the glass: northern lights, and the way of the sleigh
	const aurora: BoardLayout["aurora"] = [];
	const arc = (radius: number, from: number, to: number, distance: number): (Led & { at: number })[] => {
		const n = Math.max(6, Math.round((radius * r * (to - from)) / distance));
		return Array.from({ length: n + 1 }, (_, i) => {
			const a = lerp(from, to, i / n);
			return { x: cx + radius * r * Math.cos(a), y: cy + radius * r * Math.sin(a), at: i / n };
		});
	};
	const span = 0.62;
	for (const [row, radius] of [0.915, 0.835].entries()) aurora.push(...arc(radius, -Math.PI + span, -span, step * 0.82).map((l) => ({ ...l, row })));
	const santa = arc(0.735, -Math.PI + span + 0.06, -span - 0.06, step * 0.95);
	for (const l of [...aurora, ...santa]) parts.push({ kind: "led", x: l.x, y: l.y, w: ledSize * 1.7, h: ledSize });
	named("aurora", "0..100", 0.88, -0.5 + (font * 1.1) / r, "right");
	named("santa", "0 or 1", -0.82, -0.36, "left");
	named("snow_cover", "0..100", 0, 0.885, "center");
	if (wide) {
		const p = at(-0.93, -0.13);
		for (const [i, text] of ["falling flakes:", "snow  wind", "speed  flake_size"].entries()) {
			label(text, p.x, p.y + i * line, "left", i > 0);
			inside.push({ x: p.x - 3, y: p.y + i * line - font * 0.7, w: width(text) + 12, h: font * 1.4 });
		}
	}

	// Lines from the names to the ends of the arcs
	if (!tiny) for (const [a, b, c, d] of [[0.8, -0.475, 0.765, -0.51], [-0.64, -0.415, -0.6, -0.445]] as const) {
		const p = at(a, b), q = at(c, d);
		print.push([[p.x, p.y], [q.x, q.y]]);
	}

	// The matrix fills the rest
	const pitch = clamp(r * 0.069, 11, 22);
	const n = Math.floor((r * 0.95) / pitch);
	const rows: number[] = [], columns: number[] = [];
	for (let i = -n; i <= n; i++) {
		rows.push(cy + i * pitch);
		columns.push(cx + i * pitch);
	}
	const snow: Led[] = [];
	const near = [...aurora, ...santa, ...smoke, ...roof];
	for (const y of rows)
		for (const x of columns) {
			const u = (x - cx) / r, v = (y - cy) / r;
			if (Math.hypot(u, v) > 0.955) continue;
			if (inside.some((b) => x > b.x - ledSize && x < b.x + b.w + ledSize && y > b.y - ledSize * 0.4 && y < b.y + b.h + ledSize * 0.4)) continue;
			if ((Math.hypot(star.x - x, star.y - y) < ledSize * 3.4 || near.some((l) => Math.abs(l.x - x) < pitch * 0.62 && Math.abs(l.y - y) < pitch * 0.55))) continue;
			if (Math.abs(x - pot.x) < pot.w / 2 + ledSize * 2 && Math.abs(y - pot.y) < pot.h / 2 + ledSize * 1.6) continue;
			// Not in the tree
			const d = Math.abs(u - trunk);
			if (v > -0.47 && v < 0.52 && d < lerp(0.1, 0.43, (v + 0.4) / 0.74) + 0.035) continue;
			if (v >= 0.4 && v < 0.52 && d < 0.1) continue;
			// Nor in the house
			const e = Math.abs(u - house);
			if (v > ridge - 0.05 + e * 0.75 && v < floor + 0.02 && e < 0.26) continue;
			if (u > house + 0.04 && u < house + 0.18 && v > -0.02 && v < 0.2) continue;
			snow.push({ x, y });
			parts.push({ kind: "led", x, y, w: ledSize * 1.6, h: ledSize * 0.95 });
		}

	// ------------------------------------------------------------ around it

	const p = small ? 5 : clamp(r / 48, 5, 12);
	const router = new Router(board.x + 6, board.y + 6, right - 6, bottom - 6, p);
	const pairs: { a: [number, number]; b: [number, number]; through?: boolean }[] = [];
	const ring = r + (small ? 5 : 8);
	const holes: Led[] = [];
	if (!small) for (const x of [board.x + 17, right - 17]) for (const y of [board.y + 17, bottom - 17]) holes.push({ x, y });

	/** The largest free rectangle in a corner of the globe's square, as wide as `want`. */
	const free = (want: number) => {
		const dx = globe.w / 2, dy = globe.h / 2;
		const inner = Math.max(0, dx - want);
		return dy - Math.sqrt(Math.max(0, ring * ring - inner * inner));
	};
	const left = globe.x + (landscape ? 4 : pad), end = globe.x + globe.w - (landscape ? 4 : pad);
	const low = globe.y + globe.h;

	/** Where there is no room for decoration. */
	const taken: Rect[] = [];
	const take = (x: number, y: number, w: number, h: number) => void taken.push({ x: x - w / 2, y: y - h / 2, w, h });
	const smd: Part[] = [];
	/** Put a part on the board if nothing is in its way. */
	const place = (part: Part, space = 6): boolean => {
		const w = part.w + 2 * space, h = part.h + 2 * space + (part.ref ? 10 : 0);
		const x = part.x - w / 2, y = part.y - part.h / 2 - space;
		if (x < board.x + 12 || y < board.y + 12 || x + w > right - 12 || y + h > bottom - footer - 4) return false;
		const nx = clamp(cx, x, x + w), ny = clamp(cy, y, y + h);
		if (Math.hypot(nx - cx, ny - cy) < ring + 2 * p) return false;
		if (taken.some((t) => x < t.x + t.w && t.x < x + w && y < t.y + t.h && t.y < y + h)) return false;
		taken.push({ x, y, w, h });
		smd.push(part);
		return true;
	};
	// DS1, DS2 ... where the name leaves room
	if (!small) for (const [i, d] of displays.entries())
		if (d.name !== "message" && d.body.w - width(d.name) > 58) labels.push({ text: `DS${i + 1}`, x: d.body.x + d.body.w, y: d.body.y - line + above, size: 8.5, align: "right", bold: false });
	for (const d of displays) taken.push({ x: d.body.x - 8, y: d.body.y - line - 2, w: d.body.w + 16, h: d.body.h + line * 2 + 4 });

	// Lower right: the button
	const size = clamp(free(globe.w / 2 - r * 0.72) * 0.6, 22, 42);
	const button = { x: end - size / 2 - 3, y: low - size / 2 - font * 1.5 - 5, size };
	parts.push({ kind: "switch", x: button.x, y: button.y, w: size, h: size });
	label("shake", button.x, button.y + size / 2 + font * 0.8, "center");
	if (!small) label("press me", Math.min(button.x, right - 8 - width("press me") / 2), button.y - size / 2 - font * 0.85, "center", false);
	take(button.x, button.y, size + 16, size + font * 4.4);

	// Lower left: the jumper for the mode
	const pin = small ? 10 : 13;
	const jumper = { x: left + width("raw ") + pin * 1.5, y: low - font * (small ? 1.6 : 2.6) };
	parts.push({ kind: "header", x: jumper.x, y: jumper.y, w: pin * 3, h: pin });
	label("mode", jumper.x, jumper.y - pin * 0.5 - font * 0.95, "center");
	label("raw", jumper.x - pin * 1.5 - 5, jumper.y, "right", false);
	label("scene", jumper.x + pin * 1.5 + 5, jumper.y, "left", false);
	take(jumper.x + 6, jumper.y - font * 0.6, pin * 3 + width("raw  scene ") + 12, pin + font * 2.4);

	// Upper right: the link, and what is known about it
	const status = {} as BoardLayout["status"];
	const plug = top - board.y > 30 && !small;
	const connector = { x: end - 62, y: board.y + 15 };
	if (plug) {
		parts.push({ kind: "connector", ...connector, w: 78, h: 18 });
		label("dom_link", end - width("port 7001 "), connector.y + 29, "right", false);
		label("port 7001", end, connector.y + 29, "right", false);
		take(end - 62, connector.y + 14, 140, 52);
	}
	const distance = font * (small ? 1.3 : 1.45);
	// Beside the globe if there is room, away from the line of the page
	const aside = small && globe.w / 2 - ring > width("connected") + ledSize + 10;
	const statusTop = plug ? connector.y + 49 : aside ? cy - 1.5 * distance : globe.y + font * 0.6;
	for (const [i, name] of (["enable", "connected", "rx", "tx"] as const).entries()) {
		const l = { x: end - 6, y: statusTop + i * distance };
		status[name] = l;
		parts.push({ kind: "led", ...l, w: ledSize * 1.8, h: ledSize * 1.1 });
		const real = name === "enable" || name === "connected";
		label(real || small ? name : name === "rx" ? "rx from Linux" : "tx to Linux", l.x - ledSize - 6, l.y, "right", real);
	}
	take(end - 45, statusTop + distance * 1.5, 100, distance * 4);

	// Upper left: the driver
	const chip = small ? 30 : clamp(r * 0.2, 40, 100);
	const u1 = { x: left + chip / 2 + (small ? 4 : 12), y: globe.y + chip / 2 + (small ? 0 : 8) };
	[u1.x, u1.y] = router.snap(u1.x, u1.y);
	const pins = Math.floor((chip * 0.8) / p);
	const pinsAt = (side: 0 | 1 | 2 | 3) => Array.from({ length: pins }, (_, i): [number, number] => {
		const along = (i - Math.floor(pins / 2)) * p, out = Math.round((chip / 2 + p * 0.8) / p) * p;
		return side === 0 ? [u1.x + along, u1.y - out] : side === 1 ? [u1.x + out, u1.y + along] : side === 2 ? [u1.x + along, u1.y + out] : [u1.x - out, u1.y + along];
	});
	parts.push({ kind: "qfp", ...u1, w: chip, h: chip, mark: small ? "" : "snowglobe.c" });
	take(u1.x, u1.y, chip + 4 * p, chip + 4 * p);
	if (!small) labels.push({ text: "U1", x: u1.x - chip / 2 - 4, y: u1.y - chip / 2 - 12, size: 8.5, align: "left", bold: false });

	router.block((x, y) => Math.hypot(x - cx, y - cy) < ring);
	router.block((x, y) => holes.some((o) => Math.hypot(x - o.x, y - o.y) < 15));
	router.block((x, y) => Math.abs(x - u1.x) < chip / 2 && Math.abs(y - u1.y) < chip / 2, [0]);
	router.block((x, y) => Math.abs(x - button.x) < size / 2 + 2 && Math.abs(y - button.y) < size / 2 + 2, [0]);
	router.block((x, y) => Math.abs(x - jumper.x) < pin * 1.6 && Math.abs(y - jumper.y) < pin * 0.6, [0]);
	if (plug) router.block((x, y) => Math.abs(x - connector.x) < 40 && Math.abs(y - connector.y) < 9, [0]);

	const upper = pinsAt(0), outer = pinsAt(1), lower = pinsAt(2), far = pinsAt(3);
	/** Where a trace reaches the globe, and goes on under the ring. */
	const spokes: [number, number][][] = [];
	const onRing = (a: number): [number, number] => {
		const end = router.snap(cx + (ring + p * 1.2) * Math.cos(a), cy + (ring + p * 1.2) * Math.sin(a));
		const k = r / Math.hypot(end[0] - cx, end[1] - cy);
		spokes.push([end, [cx + (end[0] - cx) * k, cy + (end[1] - cy) * k]]);
		return end;
	};

	if (!small) {
		// The crystal and its two capacitors
		const y1 = { x: u1.x + chip / 2 + 56, y: u1.y - chip * 0.42 };
		if (place({ kind: "crystal", ...y1, w: 34, h: 13, mark: "16.000", ref: "Y1" })) {
			pairs.push({ a: outer[0]!, b: router.snap(y1.x - 20, y1.y) }, { a: upper.at(-1)!, b: router.snap(y1.x + 20, y1.y - p) });
		}
		for (let i = 0; i < 4; i++) {
			const c = { x: u1.x + (i - 1.5) * 4 * p, y: u1.y + chip / 2 + 34 };
			if (place({ kind: "capacitor", ...c, w: 6, h: 11, upright: true, ref: `C${i + 1}` }, 3)) pairs.push({ a: lower[Math.round((i + 0.5) * (pins / 4)) - 1] ?? lower[0]!, b: router.snap(c.x, c.y - 8) });
		}
	}

	// Two drivers beside the globe feed the rows and columns; without room for them the first chip does
	const beside = cx - ring - board.x;
	const sides: [Part, number, string][] = [];
	if (beside > 62) {
		const w = 22, h = clamp(r * 0.22, 40, 60);
		const y = cy + (small ? 0 : 6);
		sides.push([{ kind: "soic", x: board.x + beside * 0.42, y, w, h, upright: true, ref: "U2", mark: "rows" }, 0, "left"]);
		sides.push([{ kind: "soic", x: 2 * cx - board.x - beside * 0.42, y, w, h, upright: true, ref: "U4", mark: "cols" }, 0, "right"]);
	}
	let fed = 0;
	for (const [part, , side] of sides) {
		if (!place(part, 4)) continue;
		fed++;
		const sign = side === "left" ? 1 : -1;
		router.block((x, y) => Math.abs(x - part.x) < part.w / 2 && Math.abs(y - part.y) < part.h / 2, [0]);
		const count = Math.floor(part.h / 6.4);
		for (let i = 0; i < count; i++) {
			const y = part.y + (i - (count - 1) / 2) * 6.4;
			const a = router.snap(part.x + sign * (part.w / 2 + 5), y);
			const angle = (side === "left" ? Math.PI : 0) + -sign * ((i - (count - 1) / 2) * 0.052 + (part.y - cy) / r);
			pairs.push({ a, b: onRing(angle) });
			if (i < 3) pairs.push({ a: side === "left" ? lower[i + 1]! : upper[i]!, b: router.snap(part.x - sign * (part.w / 2 + 5), y) });
		}
	}
	for (let i = 0; i < outer.length; i++) if (i || small) pairs.push({ a: outer[i]!, b: onRing(lerp(-2.42, -2.02, i / (outer.length - 1)) + (landscape ? -0.1 : 0)) });
	if (!fed) for (let i = 0; i < Math.min(4, lower.length); i++) pairs.push({ a: lower.at(-1 - i)!, b: onRing(Math.PI - 0.12 + i * 0.045 + (small ? -0.2 : 0)) });

	// The displays pass clock, data and load on to the next
	const spots = (d: Display, side: -1 | 1): [number, number][] => [-1, 0, 1].map((i) => router.snap(side < 0 ? d.body.x - p * 0.6 : d.body.x + d.body.w + p * 0.6, d.y + i * p * 2));
	for (const d of displays) {
		const b = d.body;
		router.block((x, y) => x > b.x + p && x < b.x + b.w - p && y > b.y && y < b.y + b.h, [0]);
	}
	const first = spots(displays[0]!, -1);
	for (let i = 0; i < 3; i++) if (far[i]) pairs.push({ a: far.at(-1 - i)!, b: first[i]! });
	for (let i = 1; i < displays.length; i++) {
		const a = spots(displays[i - 1]!, 1), b = spots(displays[i]!, -1);
		for (let k = 0; k < 3; k++) pairs.push({ a: a[k]!, b: b[k]! });
	}

	if (plug) {
		for (let i = 0; i < 4; i++) {
			const pin = upper.at(-2 - i);
			if (pin) pairs.push({ a: pin, b: router.snap(connector.x - 24 + i * 12, connector.y + 16), through: true });
		}
	}
	if (!small) {
		// A resistor for each LED beside it, where there is room
		for (const l of Object.values(status)) {
			const x = end - width("rx from Linux") - ledSize - 33;
			if (Math.hypot(x - 10 - cx, l.y - cy) > ring + p * 2) smd.push({ kind: "resistor", x, y: l.y, w: 13, h: 6.5 });
		}
	}
	pairs.push({ a: router.snap(button.x - size / 2 - 5, button.y - size * 0.3), b: onRing(0.86) });
	pairs.push({ a: router.snap(jumper.x - pin, jumper.y - pin), b: lower[0]!, through: true });
	for (const l of labels) taken.push({ x: l.align === "left" ? l.x : l.align === "right" ? l.x - width(l.text) : l.x - width(l.text) / 2, y: l.y - l.size * 0.7, w: width(l.text), h: l.size * 1.4 });

	if (!small) {
		// What every board has: a large capacitor, test points, a few more small parts
		for (const side of [-1, 1]) place({ kind: "electrolytic", x: side < 0 ? board.x + 34 : right - 34, y: cy + r * 0.42, w: 24, h: 24, ref: side < 0 ? "C5" : "C6" });
		for (let i = 0; i < 3; i++) place({ kind: "testpoint", x: board.x + 24 + i * 20, y: cy + r * 0.62, w: 8, h: 8, ref: `TP${i + 1}` }, 2);
		for (let i = 0; i < 4; i++) place({ kind: "resistor", x: right - 26, y: cy - r * 0.42 + i * 15, w: 13, h: 6.5, ...(i === 3 && { ref: "R9-12" }) }, 3);
		for (let i = 0; i < 4; i++) place({ kind: "resistor", x: board.x + 30, y: cy - r * 0.34 + i * 15, w: 13, h: 6.5, ...(i === 3 && { ref: "R5-8" }) }, 3);
	}
	for (const s of smd) router.block((x, y) => Math.abs(x - s.x) < s.w / 2 + 1 && Math.abs(y - s.y) < s.h / 2 + 1, [0]);
	parts.push(...smd);
	// On this side no trace runs through the print
	for (const l of labels) {
		const x0 = l.align === "left" ? l.x : l.align === "right" ? l.x - width(l.text, l.size) : l.x - width(l.text, l.size) / 2;
		const x1 = x0 + width(l.text, l.size);
		router.block((x, y) => x > x0 - 2 && x < x1 + 2 && Math.abs(y - l.y) < l.size * 0.65, [0]);
	}
	router.connect(pairs);
	router.routes.traces.push(...spokes.map((points) => ({ layer: 0 as const, points })));

	// The foot of the board says what all the names are
	const path = "/sys/class/snowglobe/globe0/";
	const foot = bottom - footer * 0.5 - (small ? 0 : 2);
	const long = `bold names are files in ${path}`;
	const example = "echo 80 > wind";
	const room = board.w - (small ? 12 : 70);
	if (width(`${long}    ${example}`) < room) {
		const x = board.x + (board.w - width(`${long}    ${example}`)) / 2;
		label(long.slice(0, -path.length), x, foot, "left", false);
		label(path, x + width(long.slice(0, -path.length)), foot);
		label(example, x + width(`${long}    `), foot, "left", false);
	} else if (width(long) < room) {
		label(long.slice(0, -path.length), board.x + (board.w - width(long)) / 2, foot, "left", false);
		label(path, board.x + (board.w - width(long)) / 2 + width(long.slice(0, -path.length)), foot);
	} else {
		label(path, board.x + board.w / 2, foot, "center");
	}

	return {
		w, h, board, holes, cx, cy, r, font, ledSize, parts, labels, displays, print, gold,
		matrix: { rows, columns, pitch }, routes: router.routes, trace: p * 0.3,
		snow, roof, tree, star, aurora, santa, windows, smoke, status, chains, button,
	};
}
