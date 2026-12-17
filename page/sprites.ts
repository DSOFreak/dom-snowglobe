// SPDX-License-Identifier: MIT
// Small pictures drawn once and then copied many times per frame: copying is
// much cheaper than drawing paths and gradients again.

import { type Rgb, css } from "./palette.ts";

type Ctx = CanvasRenderingContext2D;

function sprite(width: number, height: number, draw: (c: Ctx) => void): HTMLCanvasElement {
	const canvas = document.createElement("canvas");
	canvas.width = Math.ceil(width);
	canvas.height = Math.ceil(height);
	draw(canvas.getContext("2d")!);
	return canvas;
}

/** A round spot that fades out; `stops` are pairs of radius and alpha. */
export function spot(size: number, color: Rgb, stops: [number, number][]): HTMLCanvasElement {
	return sprite(size, size, (c) => {
		const r = size / 2;
		const g = c.createRadialGradient(r, r, 0, r, r, r);
		for (const [at, alpha] of stops) g.addColorStop(at, css(color, alpha));
		c.fillStyle = g;
		c.fillRect(0, 0, size, size);
	});
}

/** A light bulb that is on: a white core in a coloured glow. */
export function bulb(color: Rgb): HTMLCanvasElement {
	return sprite(96, 96, (c) => {
		c.drawImage(spot(96, color, [[0, 0.95], [0.12, 0.8], [0.2, 0.34], [0.45, 0.12], [1, 0]]), 0, 0);
		c.drawImage(spot(24, [255, 255, 245], [[0, 1], [0.4, 0.75], [1, 0]]), 36, 36);
	});
}

/** A snow crystal with six arms. */
export function crystal(): HTMLCanvasElement {
	return sprite(64, 64, (c) => {
		c.translate(32, 32);
		c.strokeStyle = "#fff";
		c.lineCap = "round";
		c.lineWidth = 3.4;
		c.beginPath();
		for (let i = 0; i < 6; i++) {
			c.rotate(Math.PI / 3);
			c.moveTo(0, 0);
			c.lineTo(0, -28);
			for (const [y, d] of [[-12, 7], [-20, 6]] as const) {
				c.moveTo(-d, y - d * 0.8);
				c.lineTo(0, y);
				c.lineTo(d, y - d * 0.8);
			}
		}
		c.stroke();
	});
}

/** The light of the star on the tree. */
export function starlight(): HTMLCanvasElement {
	return sprite(192, 192, (c) => {
		c.drawImage(spot(192, [255, 214, 130], [[0, 0.75], [0.14, 0.45], [0.4, 0.12], [1, 0]]), 0, 0);
		c.translate(96, 96);
		for (let i = 0; i < 8; i++) {
			const long = i % 2 ? 40 : 90;
			const g = c.createLinearGradient(0, 0, 0, -long);
			g.addColorStop(0, "rgba(255,244,208,.95)");
			g.addColorStop(1, "rgba(255,236,180,0)");
			c.fillStyle = g;
			c.beginPath();
			c.moveTo(-3, 0);
			c.lineTo(0, -long);
			c.lineTo(3, 0);
			c.fill();
			c.rotate(Math.PI / 4);
		}
	});
}

/** One strip of an aurora curtain: bright at the lower edge, fading upwards. */
export function curtain(): HTMLCanvasElement {
	return sprite(1, 128, (c) => {
		const g = c.createLinearGradient(0, 0, 0, 128);
		g.addColorStop(0, "rgba(150,90,220,0)");
		g.addColorStop(0.3, "rgba(132,100,224,.24)");
		g.addColorStop(0.55, "rgba(64,190,186,.5)");
		g.addColorStop(0.76, "rgba(110,255,180,.95)");
		g.addColorStop(0.88, "rgba(90,240,170,.4)");
		g.addColorStop(1, "rgba(80,230,170,0)");
		c.fillStyle = g;
		c.fillRect(0, 0, 1, 128);
	});
}

export const SLEIGH_WIDTH = 250;
export const SLEIGH_HEIGHT = 80;

function reindeer(c: Ctx, x: number, y: number, step: number, color: string): void {
	c.save();
	c.translate(x, y);
	c.strokeStyle = c.fillStyle = color;
	c.lineCap = c.lineJoin = "round";
	// Legs: gathered or stretched
	c.lineWidth = 1.9;
	c.beginPath();
	for (const [hip, knee, foot] of step
		? [[-9, -14, -20], [-7, -11, -15], [7, 13, 19], [5, 10, 15]]
		: [[-9, -7, -12], [-7, -3, -6], [7, 11, 8], [5, 7, 2]]) {
		c.moveTo(hip!, 2);
		c.lineTo(knee!, 8);
		c.lineTo(foot!, step ? 12 : 14);
	}
	c.stroke();
	// Body, neck, head
	c.beginPath();
	c.ellipse(0, 0, 11.5, 4.8, -0.08, 0, 6.2832);
	c.fill();
	c.lineWidth = 4.6;
	c.beginPath();
	c.moveTo(8, -1);
	c.lineTo(14, -9);
	c.stroke();
	c.lineWidth = 3.6;
	c.beginPath();
	c.moveTo(14, -10.5);
	c.lineTo(19.5, -8.5);
	c.stroke();
	c.lineWidth = 2;
	c.beginPath();
	c.moveTo(-11, -2);
	c.lineTo(-14, -4);
	c.stroke();
	// Antlers
	c.lineWidth = 1.2;
	c.beginPath();
	c.moveTo(13.5, -12);
	c.quadraticCurveTo(10, -17, 13, -22);
	c.moveTo(11.8, -17);
	c.lineTo(8, -19.5);
	c.moveTo(14.5, -12);
	c.quadraticCurveTo(14, -17, 18, -20);
	c.stroke();
	c.restore();
}

/** Sleigh and reindeer flying to the right, in one of two steps of the gallop. */
export function sleigh(step: number, scale: number): HTMLCanvasElement {
	return sprite(SLEIGH_WIDTH * scale, SLEIGH_HEIGHT * scale, (c) => {
		c.scale(scale, scale);
		c.lineCap = c.lineJoin = "round";
		c.strokeStyle = "rgba(236,200,120,.75)";
		c.lineWidth = 1;
		c.beginPath();
		c.moveTo(62, 44);
		c.quadraticCurveTo(130, 46, 222, 24);
		c.stroke();
		for (let i = 0; i < 4; i++) {
			const x = 106 + i * 37;
			reindeer(c, x, 46 - i * 5 - (i + step) % 2 * 2, (i + step) % 2, i % 2 ? "#b58a66" : "#a0785a");
		}
		c.drawImage(spot(20, [255, 70, 50], [[0, 1], [0.25, 0.9], [0.45, 0.3], [1, 0]]), 227, 12);
		// Runners
		c.strokeStyle = "#e8c070";
		c.lineWidth = 2.2;
		c.beginPath();
		c.moveTo(8, 66);
		c.lineTo(58, 66);
		c.quadraticCurveTo(70, 65, 68, 55);
		c.moveTo(22, 66);
		c.lineTo(24, 58);
		c.moveTo(48, 66);
		c.lineTo(47, 58);
		c.stroke();
		// Sack, rider
		c.fillStyle = "#8a6238";
		c.beginPath();
		c.ellipse(19, 34, 13, 14, -0.3, 0, 6.2832);
		c.fill();
		c.fillStyle = "#d8343a";
		c.beginPath();
		c.ellipse(43, 38, 9.5, 12, 0.1, 0, 6.2832);
		c.fill();
		c.strokeStyle = "#d8343a";
		c.lineWidth = 5;
		c.beginPath();
		c.moveTo(45, 34);
		c.lineTo(58, 39);
		c.stroke();
		c.fillStyle = "#f2cfae";
		c.beginPath();
		c.arc(46, 23, 5.4, 0, 6.2832);
		c.fill();
		c.fillStyle = "#fff";
		c.beginPath();
		c.ellipse(48, 28, 5.4, 5.6, 0, 0, 6.2832);
		c.fill();
		c.fillStyle = "#d8343a";
		c.beginPath();
		c.moveTo(40.5, 20);
		c.quadraticCurveTo(42, 10, 32, 13);
		c.quadraticCurveTo(46, 5, 52, 19);
		c.fill();
		c.strokeStyle = "#fff";
		c.lineWidth = 3;
		c.beginPath();
		c.moveTo(40.5, 20.5);
		c.lineTo(51.5, 19);
		c.moveTo(32, 13);
		c.lineTo(32, 13);
		c.stroke();
		// Body of the sleigh
		c.fillStyle = "#a3222c";
		c.beginPath();
		c.moveTo(4, 26);
		c.quadraticCurveTo(8, 42, 20, 42);
		c.lineTo(50, 45);
		c.quadraticCurveTo(62, 46, 66, 36);
		c.quadraticCurveTo(74, 52, 58, 59);
		c.lineTo(18, 59);
		c.quadraticCurveTo(4, 56, 4, 26);
		c.fill();
		c.strokeStyle = "#e8c070";
		c.lineWidth = 1.8;
		c.beginPath();
		c.moveTo(4, 26);
		c.quadraticCurveTo(8, 42, 20, 42);
		c.lineTo(50, 45);
		c.quadraticCurveTo(62, 46, 66, 36);
		c.stroke();
	});
}
