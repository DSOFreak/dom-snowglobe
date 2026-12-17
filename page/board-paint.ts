// SPDX-License-Identifier: MIT
// Paints the circuit board with everything switched off. The light comes from
// the upper left.

import { type BoardLayout, type Label, type Part, type Rect } from "./board-layout.ts";

import { PITCH, colon, unlit } from "./segments.ts";

type Ctx = CanvasRenderingContext2D;

const SILK = "#e9eef0";
const SILK_DIM = "rgba(226,234,238,.86)";
const GOLD = "#d8b25c";
export const FONT = 'ui-monospace,"Cascadia Mono","SF Mono",Menlo,Consolas,"DejaVu Sans Mono","Liberation Mono",monospace';
export const font = (size: number, bold: boolean): string => `${bold ? 700 : 400} ${size.toFixed(2)}px ${FONT}`;

function box(c: Ctx, x: number, y: number, w: number, h: number, r: number, fill: string): void {
	c.beginPath();
	c.roundRect(x, y, w, h, r);
	c.fillStyle = fill;
	c.fill();
}
function disc(c: Ctx, x: number, y: number, r: number, fill: string): void {
	c.beginPath();
	c.arc(x, y, r, 0, 7);
	c.fillStyle = fill;
	c.fill();
}
function line(c: Ctx, points: [number, number][]): void {
	c.moveTo(...points[0]!);
	for (const p of points.slice(1)) c.lineTo(...p);
}
/** The shadow of a part that stands `height` over the board. */
function shadow(c: Ctx, height: number, draw: () => void): void {
	c.save();
	c.shadowColor = "rgba(0,4,14,.6)";
	c.shadowBlur = height * 1.5 * c.getTransform().a;
	c.shadowOffsetX = c.shadowOffsetY = height * 0.7 * c.getTransform().a;
	draw();
	c.restore();
}
function text(c: Ctx, s: string, x: number, y: number, size: number, color: string, bold = false, align: CanvasTextAlign = "center"): void {
	c.font = font(size, bold);
	c.textAlign = align;
	c.textBaseline = "middle";
	c.fillStyle = color;
	c.fillText(s, x, y);
}
function metal(c: Ctx, x: number, y: number, w: number, h: number, r = 0.8): void {
	box(c, x, y, w, h, r, "#b9bec2");
	box(c, x, y, w, h * 0.45, r, "rgba(255,255,255,.45)");
}

export function paintBoard(c: Ctx, l: BoardLayout): void {
	const { board } = l;
	const small = !l.holes.length;
	const edge = small ? 7 : 12;
	c.lineJoin = "round";
	c.lineCap = "round";

	// The board: its edge, the solder mask, and copper under it
	shadow(c, 9, () => box(c, board.x, board.y, board.w, board.h, edge, "#0a1a2e"));
	box(c, board.x, board.y, board.w, board.h, edge, "#8d8a5c");
	const mask = c.createLinearGradient(board.x, board.y, board.x + board.w * 0.7, board.y + board.h);
	mask.addColorStop(0, "#1a4a80");
	mask.addColorStop(0.5, "#143c69");
	mask.addColorStop(1, "#0f2f54");
	c.beginPath();
	c.roundRect(board.x + 1, board.y + 1, board.w - 1.6, board.h - 1.6, edge - 1);
	c.fillStyle = "#0b2039";
	c.fill();
	c.beginPath();
	c.roundRect(board.x + 4, board.y + 4, board.w - 8, board.h - 8, edge - 3);
	c.fillStyle = mask;
	c.fill();

	traces(c, l);
	globe(c, l);
	if (!small) for (const hole of l.holes) mounting(c, hole.x, hole.y);

	// Print lies under the parts
	c.strokeStyle = SILK;
	c.lineWidth = small ? 1.1 : 1.4;
	c.beginPath();
	for (const p of l.print) line(c, p);
	c.stroke();
	for (const p of l.parts) part(c, p);
	for (const d of l.displays) {
		const b = d.body;
		c.strokeStyle = SILK_DIM;
		c.lineWidth = 1;
		c.beginPath();
		c.roundRect(b.x - 2.5, b.y - 2.5, b.w + 5, b.h + 5, 2);
		c.stroke();
		display(c, b);
		c.fillStyle = d.name === "shakes" || d.name === "clicks" || d.name === "fps" ? "#142019" : "#26151a";
		for (let i = 0; i < d.digits; i++) unlit(c, digitX(d, i), d.y, d.h);
		if (d.name === "time_of_day") colon(c, colonX(d), d.y, d.h);
	}
	for (const label of l.labels) silk(c, label);
}

type Digits = { name: string; x: number; h: number };
/** The clock has room for its colon in the middle. */
export const digitX = (d: Digits, i: number): number => d.x + i * PITCH * d.h + (d.name === "time_of_day" && i > 1 ? 0.3 * d.h : 0);
export const colonX = (d: Digits): number => d.x + 1.5 * PITCH * d.h + 0.15 * d.h;

function silk(c: Ctx, l: Label): void {
	text(c, l.text, l.x, l.y, l.size, l.bold ? SILK : SILK_DIM, l.bold, l.align);
}

function traces(c: Ctx, l: BoardLayout): void {
	const { routes, trace } = l;
	// Traces on the other side shine through a little
	c.strokeStyle = "rgba(6,20,40,.5)";
	c.lineWidth = trace;
	c.beginPath();
	for (const t of routes.traces) if (t.layer === 1) line(c, t.points);
	c.stroke();
	// On this side copper covers everything but a gap around each trace
	const top = () => {
		c.beginPath();
		for (const t of routes.traces) if (t.layer === 0) line(c, t.points);
		c.stroke();
	};
	c.strokeStyle = "#0a223c";
	c.lineWidth = trace * 2.7;
	top();
	c.strokeStyle = "#3673b4";
	c.lineWidth = trace;
	top();
	for (const [x, y] of routes.vias) via(c, x, y, trace * 1.25);
	// Vias that tie the copper of both sides together, along the edge
	const step = 24, { board } = l;
	const stitch = (x: number, y: number) => {
		// Not through the print
		if (!l.labels.some((t) => Math.abs(t.y - y) < t.size && Math.abs(t.x - x) < t.text.length * t.size * (t.align === "center" ? 0.35 : 0.7))) via(c, x, y, 1.3);
	};
	for (let x = board.x + 40; x < board.x + board.w - 34; x += step) for (const y of [board.y + 8, board.y + board.h - 8]) stitch(x, y);
	for (let y = board.y + 40; y < board.y + board.h - 34; y += step) for (const x of [board.x + 8, board.x + board.w - 8]) stitch(x, y);
}

function via(c: Ctx, x: number, y: number, r: number): void {
	disc(c, x, y, r + 0.8, "#2c629b");
	disc(c, x, y, r * 0.55, "#071526");
}

function mounting(c: Ctx, x: number, y: number): void {
	disc(c, x, y, 11, "#0a2038");
	disc(c, x, y, 10, GOLD);
	disc(c, x - 0.6, y - 0.6, 9, "#e6c67c");
	for (let i = 0; i < 8; i++) disc(c, x + 7.7 * Math.cos(i * 0.785), y + 7.7 * Math.sin(i * 0.785), 0.8, "#7d632c");
	disc(c, x, y, 5.8, "#8a6d2f");
	disc(c, x + 0.4, y + 0.4, 5.2, "#14181b");
}

function globe(c: Ctx, l: BoardLayout): void {
	const { cx, cy, r, matrix } = l;
	const small = !l.holes.length;
	// No copper around the matrix: bare board under the mask
	const glass = c.createRadialGradient(cx - r * 0.3, cy - r * 0.45, r * 0.1, cx, cy, r);
	glass.addColorStop(0, "#0f2a4b");
	glass.addColorStop(0.7, "#0a1e38");
	glass.addColorStop(1, "#081729");
	disc(c, cx, cy, r + (small ? 3 : 5), "#071628");
	c.beginPath();
	c.arc(cx, cy, r, 0, 7);
	c.fillStyle = glass;
	c.fill();

	// Rows and columns of the matrix
	c.save();
	c.beginPath();
	c.arc(cx, cy, r * 0.965, 0, 7);
	c.clip();
	c.lineWidth = small ? 0.7 : 0.9;
	const half = l.ledSize * 0.95;
	c.strokeStyle = "rgba(60,112,170,.26)";
	c.beginPath();
	for (const y of matrix.rows) line(c, [[cx - r, y], [cx + r, y]]);
	c.stroke();
	c.strokeStyle = "rgba(60,112,170,.15)";
	c.beginPath();
	for (const x of matrix.columns) line(c, [[x + half, cy - r], [x + half, cy + r]]);
	c.stroke();
	c.restore();

	// The glass is a ring of gold, with print around it
	c.lineWidth = small ? 2 : 3.2;
	c.strokeStyle = "#8f7333";
	c.beginPath();
	c.arc(cx + 0.5, cy + 0.6, r, 0, 7);
	c.stroke();
	c.lineWidth = small ? 1.5 : 2.4;
	c.strokeStyle = GOLD;
	c.beginPath();
	c.arc(cx, cy, r, 0, 7);
	c.stroke();
	c.strokeStyle = "rgba(255,240,200,.75)";
	c.lineWidth = 0.9;
	c.beginPath();
	c.arc(cx, cy, r + 0.3, Math.PI * 1.02, Math.PI * 1.55);
	c.stroke();

	for (const [color, width, move] of [["#071628", 5.5, 0], ["#8f7333", 2.6, 0.5], [GOLD, 2, 0]] as const) {
		c.strokeStyle = color;
		c.lineWidth = small ? width * 0.62 : width;
		c.beginPath();
		for (const p of l.gold) line(c, p.map(([x, y]) => [x + move, y + move]));
		c.stroke();
	}
}

function display(c: Ctx, b: Rect): void {
	shadow(c, 4, () => box(c, b.x, b.y, b.w, b.h, 1.5, "#0b0c0e"));
	box(c, b.x, b.y, b.w, b.h, 1.5, "#2c2f33");
	const front = c.createLinearGradient(b.x, b.y, b.x, b.y + b.h);
	front.addColorStop(0, "#15171a");
	front.addColorStop(1, "#0c0d0f");
	c.beginPath();
	c.roundRect(b.x + 1, b.y + 1, b.w - 1.5, b.h - 1.5, 1.2);
	c.fillStyle = front;
	c.fill();

}

function part(c: Ctx, p: Part): void {
	const { x, y, w, h } = p;
	const x0 = x - w / 2, y0 = y - h / 2;
	switch (p.kind) {
		case "led": {
			// Pads, the white body, and the lens
			const pad = w * 0.3;
			box(c, x0 - w * 0.14, y0 - 0.4, pad, h + 0.8, 0.5, "#86703f");
			box(c, x0 + w * 1.14 - pad, y0 - 0.4, pad, h + 0.8, 0.5, "#86703f");
			box(c, x0, y0, w, h, 0.5, "#465058");
			box(c, x0 + w * 0.22, y0 + 0.3, w * 0.56, h - 0.6, 0.5, p.tint ?? "#66707a");
			break;
		}
		case "led5050": {
			for (const dy of [-0.3, 0, 0.3]) for (const s of [-1, 1]) box(c, x + s * w * 0.55 - 1.2, y + dy * h - 1, 2.4, 2, 0.4, GOLD);
			shadow(c, 1.2, () => box(c, x0, y0, w, h, 0.8, "#b9bfc2"));
			disc(c, x, y, Math.min(w, h) * 0.4, "#8c9187");
			disc(c, x, y, Math.min(w, h) * 0.34, "#c8c4a2");
			break;
		}
		case "resistor":
		case "capacitor": {
			const long = p.upright ? h : w;
			const pad = long * 0.28;
			const ends: [number, number, number, number][] = p.upright
				? [[x0 - 0.8, y0 - 1.5, w + 1.6, pad + 1.5], [x0 - 0.8, y0 + h - pad, w + 1.6, pad + 1.5]]
				: [[x0 - 1.5, y0 - 0.8, pad + 1.5, h + 1.6], [x0 + w - pad, y0 - 0.8, pad + 1.5, h + 1.6]];
			for (const e of ends) box(c, ...e, 0.6, GOLD);
			shadow(c, 1.3, () => box(c, x0, y0, w, h, 0.6, "#aeb3b7"));
			const inset = long * 0.2;
			const [bx, by, bw, bh] = p.upright ? [x0, y0 + inset, w, h - 2 * inset] : [x0 + inset, y0, w - 2 * inset, h];
			box(c, bx, by, bw, bh, 0.3, p.kind === "resistor" ? "#15171a" : "#a08462");
			box(c, bx, by, bw, bh * 0.35, 0.3, "rgba(255,255,255,.13)");
			break;
		}
		case "qfp": {
			c.lineCap = "butt";
			const n = Math.max(4, Math.floor((w * 0.86) / 4.6));
			for (let i = 0; i < n; i++) {
				const d = (i - (n - 1) / 2) * 4.6;
				metal(c, x + d - 1.1, y0 - 4.5, 2.2, h + 9, 0.4);
				metal(c, x0 - 4.5, y + d - 1.1, w + 9, 2.2, 0.4);
			}
			chip(c, x0, y0, w, h);
			disc(c, x0 + w * 0.13, y0 + h * 0.13, w * 0.04, "#0a0b0d");
			if (p.mark) {
				const size = Math.min(w / 7.6, 9);
				text(c, "driver", x, y - size * 0.9, size, "#b9c0c4");
				text(c, p.mark, x, y + size * 0.4, size, "#b9c0c4");
			}
			break;
		}
		case "soic": {
			if (p.upright) {
				const n = Math.floor(h / 6.4);
				for (let i = 0; i < n; i++) metal(c, x0 - 4, y + (i - (n - 1) / 2) * 6.4 - 1.3, w + 8, 2.6, 0.4);
				chip(c, x0, y0, w, h);
				disc(c, x0 + 4, y0 + 4, 1.2, "#08090b");
				c.save();
				c.translate(x, y);
				c.rotate(-Math.PI / 2);
				text(c, p.mark ?? "", 0, 0.5, 9, "#b9c0c4");
				c.restore();
				break;
			}
			const n = Math.max(3, Math.floor(w / 7));
			for (let i = 0; i < n; i++) metal(c, x + (i - (n - 1) / 2) * 6.4 - 1.3, y0 - 3.4, 2.6, h + 6.8, 0.4);
			chip(c, x0, y0, w, h);
			disc(c, x0 + 3.5, y0 + h - 3.5, 1.1, "#08090b");
			if (p.mark && h > 14) text(c, p.mark, x, y + 0.5, Math.min(10, h * 0.5), "#b9c0c4");
			break;
		}
		case "crystal": {
			for (const s of [-1, 1]) box(c, x + s * w * 0.42 - 3, y - 2.5, 6, 5, 0.6, GOLD);
			shadow(c, 2.5, () => box(c, x0, y0, w, h, h * 0.45, "#8d9498"));
			const can = c.createLinearGradient(x0, y0, x0, y0 + h);
			can.addColorStop(0, "#e3e7e9");
			can.addColorStop(0.5, "#b4babe");
			can.addColorStop(1, "#7f868b");
			c.beginPath();
			c.roundRect(x0 + 1.4, y0 + 1.4, w - 2.8, h - 2.8, h * 0.4);
			c.fillStyle = can;
			c.fill();
			if (p.mark) text(c, p.mark, x, y + 0.4, h * 0.5, "#3c4246");
			break;
		}
		case "connector": {
			shadow(c, 4, () => box(c, x0, y0, w, h, 1.5, "#d9d6c8"));
			box(c, x0 + 2, y0 + 2.5, w - 4, h - 7, 1, "#b5b1a0");
			for (let i = 0; i < 5; i++) {
				const px = x - 24 + i * 12;
				metal(c, px - 1.4, y0 + h - 1, 2.8, 8, 0.5);
				box(c, px - 1.2, y0 + 4, 2.4, h - 10, 0.3, "#8f7333");
			}
			box(c, x0, y0, w, 1.4, 1, "rgba(255,255,255,.6)");
			break;
		}
		case "header": {
			const pitch = w / 3; // of the pins
			c.strokeStyle = SILK_DIM;
			c.lineWidth = 1;
			c.strokeRect(x0 - 2, y0 - 2, w + 4, h + 4);
			shadow(c, 2, () => box(c, x0, y0, w, h, 1, "#17191c"));
			for (let i = 0; i < 3; i++) box(c, x0 + pitch * (i + 0.5) - 1.8, y - 1.8, 3.6, 3.6, 0.4, "#e0bf6b");
			// The jumper sits on the two pins of "raw"
			shadow(c, 3.5, () => box(c, x0 + 0.6, y0 + 0.6, pitch * 2 - 1.2, h - 1.2, 1.5, "#c23a35"));
			box(c, x0 + 1.4, y0 + 1.2, pitch * 2 - 2.8, h * 0.3, 1, "rgba(255,255,255,.22)");
			break;
		}
		case "switch": {
			for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) metal(c, x + sx * (w / 2 + 1.5) - 3, y + sy * h * 0.3 - 2, 6, 4, 0.6);
			shadow(c, 3.5, () => box(c, x0, y0, w, h, 2, "#1a1c1f"));
			const plate = c.createLinearGradient(x0, y0, x0 + w, y0 + h);
			plate.addColorStop(0, "#d4d8da");
			plate.addColorStop(1, "#8b9195");
			c.beginPath();
			c.roundRect(x0 + 1.5, y0 + 1.5, w - 3, h - 3, 1.5);
			c.fillStyle = plate;
			c.fill();
			for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) disc(c, x + sx * w * 0.38, y + sy * h * 0.38, w * 0.05, "#4c5256");
			cap(c, x, y, w, false);
			break;
		}
		case "electrolytic": {
			shadow(c, 5, () => box(c, x0, y0, w, h, 2, "#101214"));
			disc(c, x, y, w * 0.46, "#8f979c");
			disc(c, x - 0.6, y - 0.8, w * 0.4, "#b3babd");
			c.beginPath();
			c.arc(x, y, w * 0.46, Math.PI * 0.75, Math.PI * 1.25);
			c.fillStyle = "#23272a";
			c.fill();
			break;
		}
		case "testpoint":
			disc(c, x, y, w / 2 + 1, "#0a2038");
			disc(c, x, y, w / 2, GOLD);
			disc(c, x - 0.4, y - 0.5, w / 2 - 1.2, "#eacb83");
			break;
	}
	if (p.ref) text(c, p.ref, x, y0 + h + 8.5, 8.5, SILK_DIM);
}

function chip(c: Ctx, x: number, y: number, w: number, h: number): void {
	shadow(c, 2.5, () => box(c, x, y, w, h, 1.2, "#17191b"));
	const body = c.createLinearGradient(x, y, x + w, y + h);
	body.addColorStop(0, "#34383b");
	body.addColorStop(0.25, "#23262a");
	body.addColorStop(1, "#17191c");
	c.beginPath();
	c.roundRect(x, y, w, h, 1.2);
	c.fillStyle = body;
	c.fill();
	c.strokeStyle = "rgba(255,255,255,.12)";
	c.lineWidth = 0.8;
	c.strokeRect(x + 1, y + 1, w - 2, h - 2);
}

/** The plunger of the button. */
export function cap(c: Ctx, x: number, y: number, w: number, pressed: boolean): void {
	const r = w * 0.29;
	const draw = () => disc(c, x, y, r, "#8e2622");
	if (pressed) draw();
	else shadow(c, 3, draw);
	const top = c.createRadialGradient(x - r * 0.4, y - r * 0.5, 0, x, y, r);
	top.addColorStop(0, pressed ? "#b23a34" : "#f0665c");
	top.addColorStop(1, pressed ? "#7d211d" : "#b52f29");
	disc(c, x, y, r * (pressed ? 0.86 : 0.93), "#000");
	c.fillStyle = top;
	c.fill();
}


