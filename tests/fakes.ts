// SPDX-License-Identifier: MIT
// Just enough of a browser and of vsock to run the scene in Node.
import type { Connection } from "../page/link.ts";

export const settle = () => new Promise<void>((resolve) => setImmediate(() => setImmediate(resolve)));

export interface FakeConnection extends Connection {
	send(text: string): Promise<void>;
	end(): void;
	closed: boolean;
	received: string;
}

export function fakeConnection(): FakeConnection {
	let controller!: ReadableStreamDefaultController<Uint8Array>;
	const conn: FakeConnection = {
		readable: new ReadableStream({ start: (c) => void (controller = c) }),
		writable: new WritableStream({ write: (chunk) => void (conn.received += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk)) }),
		async send(text) {
			controller.enqueue(new TextEncoder().encode(text));
			await settle();
		},
		end: () => controller.close(),
		close: () => void (conn.closed = true),
		closed: false,
		received: "",
	};
	return conn;
}

/** A canvas context that takes every call and checks its numbers. */
function context(): object {
	const gradient = { addColorStop: (at: number, color: string) => check("addColorStop", [at, color]) };
	const check = (name: string, args: unknown[]) => {
		for (const a of args) if ((typeof a === "number" && !Number.isFinite(a)) || (typeof a === "string" && a.includes("NaN"))) throw new Error(`${name}(${args})`);
	};
	const own: Record<string | symbol, unknown> = { measureText: (s: string) => ({ width: s.length * 9 }), getTransform: () => ({ a: 1, e: 0, f: 0 }) };
	return new Proxy(own, {
		get: (_, name) => name in own ? own[name] : (...args: unknown[]) => {
			check(String(name), args);
			if (name === "arc" && (args[2] as number) < 0) throw new Error("negative radius");
			if (String(name).startsWith("create")) return gradient;
		},
		set: (_, name, value) => (check(String(name), [value]), (own[name] = value), true),
	});
}

class FakeElement {
	children: FakeElement[] = [];
	parent: FakeElement | undefined;
	root = false;
	style: Record<string, string> = {};
	clientWidth = 700;
	clientHeight = 850;
	width = 0;
	height = 0;
	#context = context();
	get isConnected(): boolean { return this.root || !!this.parent?.isConnected; }
	append(...els: FakeElement[]) { for (const el of els) { el.remove(); el.parent = this; this.children.push(el); } }
	remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = undefined; }
	replaceChildren() { for (const c of [...this.children]) c.remove(); }
	getContext() { return this.#context; }
	animate() { return { finished: Promise.resolve() }; }
	attributes: Record<string, string> = {};
	#listeners: [string, (e: object) => void][] = [];
	setAttribute(name: string, value: string) { this.attributes[name] = value; }
	addEventListener(name: string, f: (e: object) => void) { this.#listeners.push([name, f]); }
	fire(name: string) { for (const [n, f] of this.#listeners) if (n === name) f({}); }
	getBoundingClientRect() { return { left: 600, top: 0, width: this.clientWidth, height: this.clientHeight }; }
}

export async function fakePage({ reducedMotion = false } = {}) {
	const background = new FakeElement();
	background.root = true;
	const warnings: unknown[] = [];
	const visibility: (() => void)[] = [];
	let frames: ((now: number) => void)[] = [];
	let timers: { f: () => void; id: number }[] = [];
	const intervals: (() => void)[] = [];
	let id = 0;
	let now = 1000;
	const document = {
		hidden: false,
		createElement: () => new FakeElement(),
		addEventListener: (_: string, f: () => void) => void visibility.push(f),
		removeEventListener: (_: string, f: () => void) => void visibility.splice(visibility.indexOf(f), 1),
	};
	Object.assign(globalThis, {
		document,
		devicePixelRatio: 2,
		getComputedStyle: () => ({ position: "absolute" }),
		matchMedia: () => ({ matches: reducedMotion, addEventListener() {}, removeEventListener() {} }),
		ResizeObserver: class { observe() {} disconnect() {} },
		requestAnimationFrame: (f: (now: number) => void) => void frames.push(f),
		setTimeout: (f: () => void) => (timers.push({ f, id: ++id }), id),
		clearTimeout: (t: number) => void (timers = timers.filter((x) => x.id !== t)),
		setInterval: (f: () => void) => (intervals.push(f), intervals.length),
		clearInterval: (i: number) => void delete intervals[i - 1],
	});
	console.warn = (e: unknown) => void warnings.push(e);

	const { attachSnowglobe } = await import("../page/scene.ts");
	let onConnection!: (conn: Connection) => void;
	attachSnowglobe({ listen: (_port, f) => void (onConnection = f) }, background as unknown as HTMLElement);
	const runTimers = () => {
		const due = timers;
		timers = [];
		for (const t of due) t.f();
	};
	return {
		background, warnings,
		connect: (conn: Connection) => onConnection(conn),
		timers: runTimers,
		/** All intervals are over once. */
		ticks: () => intervals.forEach((f) => f()),
		/** Let the display show n frames; returns how many the scene drew. */
		frames(n: number): number {
			let drawn = 0;
			for (let i = 0; i < n; i++) {
				now += 40;
				const due = frames;
				frames = [];
				for (const f of due) { f(now); drawn++; }
				runTimers();
			}
			return drawn;
		},
		hide(hidden: boolean) {
			document.hidden = hidden;
			for (const f of [...visibility]) f();
		},
	};
}
