// SPDX-License-Identifier: MIT
// What page/scene.ts shares with the two pictures of the globe, page/board.ts
// and page/village.ts. They only draw; the scene keeps the state and the time.

import type { State, Values } from "./link.ts";

/** A view is larger than the pane by this much on each side, to have room to move. */
export const MARGIN = 26;

/** The terminal lies to the left of the pane, or above it on a narrow page. */
export type Side = "left" | "top";

export interface World {
	/** As the driver has sent it. */
	state: State;
	/** On their way to the state. */
	now: Values;
	/** Brightness of the light chains, 0..1, on their way too. */
	leds: number[];
	/** Seconds, multiplied by the speed. */
	time: number;
	/** Fresh snow on what is there, 0..1: grows while it snows, falls off in a shake. */
	fresh: number;
	/** The visitor wants nothing to move. */
	still: boolean;
	/** 0..1, how much the machine can afford. */
	quality: number;
	dpr: number;
	/** Where Linux is: the cable of the board comes from there. */
	side: Side;
}

export interface View {
	readonly element: HTMLElement;
	/** For those who cannot see it. */
	describe(message: string): string;
	/** The size of the element, with the margin. */
	resize(w: number, h: number): void;
	/** Draw a frame, `dt` seconds after the last. Returns true if it painted everything anew. */
	draw(dt: number): boolean;
	/** False if it is drawn only when something has changed, and does not follow the hand. */
	readonly animated: boolean;
	/** False if another frame is needed although nothing moves. */
	readonly settled: boolean;
	/** Throw up the snow. A point keeps it local. */
	shake(force: number, at?: [x: number, y: number]): void;
	/** The pane was moved: the snow stays behind. */
	push(dx: number, dy: number): void;
	/** `santa` was written. */
	santa(): void;
	/** A line came from the driver (rx) or went to it (tx). */
	signal(way: "rx" | "tx"): void;
	/** Is there a button at this place? */
	button(x: number, y: number): boolean;
	/** Show the button pressed or not. */
	press(down: boolean): void;
	/** The driver is gone. */
	off(): void;
}
