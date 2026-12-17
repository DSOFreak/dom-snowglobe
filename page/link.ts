// SPDX-License-Identifier: MIT
// The link to the driver (driver/snowglobe.c): lines of text, checked here so
// that the rest of the scene only sees known names and values in range.

/** What is needed of `vm.vsock`; a fake will do in tests. */
export interface Connection {
	readonly readable: ReadableStream<Uint8Array>;
	readonly writable: WritableStream<Uint8Array | string>;
	close(): void;
}
export interface Vsock {
	listen(port: number, onConnection: (conn: Connection) => void): unknown;
}

export const PORT = 7001;
const VERSION = 1;
/** Longer lines are dropped. The longest valid one is the message. */
const MAX_LINE = 512;
const MAX_MESSAGE = 60;

/** Smallest, largest and default value, as in the driver's table. */
export const PARAMS = {
	snow: [0, 100, 45],
	wind: [-100, 100, 12],
	flake_size: [1, 10, 4],
	speed: [0, 400, 100],
	time_of_day: [0, 1439, 1260],
	lights: [0, 100, 100],
	twinkle: [0, 100, 60],
	star: [0, 100, 100],
	windows: [0, 100, 100],
	snow_cover: [0, 100, 70],
	smoke: [0, 100, 50],
	aurora: [0, 100, 60],
	santa: [0, 1, 1],
} as const;
export type Param = keyof typeof PARAMS;
export type Values = Record<Param, number>;

/** The light chains, in the order of their colours in the scene. */
export const LEDS = ["red", "green", "blue", "amber"] as const;

/** What the globe looks like: a circuit board or a village. */
export const MODES = ["raw", "scene"] as const;
export type Mode = (typeof MODES)[number];

/** What the driver has counted or been told; read-only in sysfs. */
export const COUNTS = ["shakes", "clicks", "fps"] as const;
export type Count = (typeof COUNTS)[number];

export interface State {
	mode: Mode;
	values: Values;
	counts: Record<Count, number>;
	leds: number[];
	message: string;
}

export function defaultState(): State {
	const values = Object.fromEntries(Object.entries(PARAMS).map(([k, v]) => [k, v[2]])) as Values;
	return { mode: "raw", values, counts: { shakes: 0, clicks: 0, fps: 0 }, leds: LEDS.map(() => 255), message: "Merry Christmas" };
}

export type Command =
	| { type: "hello" }
	| { type: "set"; name: Param; value: number }
	| { type: "mode"; mode: Mode }
	| { type: "count"; name: Count; value: number }
	| { type: "message"; text: string }
	| { type: "led"; index: number; value: number }
	| { type: "start" }
	| { type: "shake"; strength: number };

function integer(text: string | undefined, min: number, max: number): number | undefined {
	if (text === undefined || !/^-?\d{1,10}$/.test(text)) return undefined;
	const value = Number(text);
	return value >= min && value <= max ? value : undefined;
}

/** One line from the driver, or undefined if it is not valid. */
export function parseLine(line: string): Command | undefined {
	if (line === `snowglobe ${VERSION}`) return { type: "hello" };
	if (line === "start") return { type: "start" };
	if (line === "set message" || line.startsWith("set message ")) {
		// No control characters, and none that change the direction of text
		const text = line.slice(12).replace(/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu, "");
		return { type: "message", text: [...text].slice(0, MAX_MESSAGE).join("") };
	}
	const [verb, name, value, ...rest] = line.split(" ");
	if (rest.length) return undefined;
	if (verb === "set" && Object.hasOwn(PARAMS, name ?? "")) {
		const range = PARAMS[name as Param];
		const v = integer(value, range[0], range[1]);
		return v === undefined ? undefined : { type: "set", name: name as Param, value: v };
	}
	if (verb === "set" && name === "mode") {
		const mode = MODES.find((m) => m === value);
		return mode && { type: "mode", mode };
	}
	if (verb === "count") {
		const count = COUNTS.find((c) => c === name);
		const v = integer(value, 0, 0xffffffff);
		return count && v !== undefined ? { type: "count", name: count, value: v } : undefined;
	}
	if (verb === "led") {
		const index = (LEDS as readonly string[]).indexOf(name ?? "");
		const v = integer(value, 0, 255);
		return index < 0 || v === undefined ? undefined : { type: "led", index, value: v };
	}
	if (verb === "shake" && value === undefined) {
		const strength = integer(name, 1, 100);
		return strength === undefined ? undefined : { type: "shake", strength };
	}
	return undefined;
}

/** Read commands until the connection ends. Invalid lines are skipped. */
export async function* commands(readable: ReadableStream<Uint8Array>): AsyncGenerator<Command> {
	const reader = readable.getReader();
	const decoder = new TextDecoder();
	let line = "";
	let greeted = false;
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) return;
			const parts = decoder.decode(value, { stream: true }).split("\n");
			for (const [i, part] of parts.entries()) {
				// One character over the limit is kept to mark the line as too long
				line = (line + part).slice(0, MAX_LINE + 1);
				if (i === parts.length - 1) break;
				const command = line.length <= MAX_LINE ? parseLine(line) : undefined;
				line = "";
				if (!greeted) {
					if (command?.type !== "hello") throw new Error("snowglobe: the driver speaks another protocol");
					greeted = true;
				}
				if (command) yield command;
			}
		}
	} finally {
		reader.releaseLock();
	}
}

/** Events for the driver. They are dropped while earlier ones wait. */
export class Reporter {
	#writer: WritableStreamDefaultWriter<Uint8Array | string>;
	#waiting = 0;
	#encoder = new TextEncoder();

	constructor(writable: WritableStream<Uint8Array | string>) {
		this.#writer = writable.getWriter();
		this.#writer.closed.catch(() => {});
	}

	send(line: string): void {
		if (this.#waiting >= 16) return;
		this.#waiting++;
		this.#writer.write(this.#encoder.encode(`${line}\n`)).catch(() => {}).finally(() => this.#waiting--);
	}
}
