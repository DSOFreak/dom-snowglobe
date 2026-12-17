// SPDX-License-Identifier: MIT
// The page side of the snow globe: shows what the driver (driver/snowglobe.c)
// says and tells it when a visitor shakes the globe.
//
//   commands -> World (state, eased values, time) -> Board | Village
//
// The page's main thread also runs the Linux that controls this scene, so the
// work per frame is kept small:
//  - What stands still is painted only when it changes. Only lights, snow and
//    smoke are drawn in every frame.
//  - At most 30 frames per second, 20 without a GPU, less snow on a slow machine.
//  - No frames at all while the page is hidden or with reduced motion. The
//    board is drawn only when a value changes.

import { Board } from "./board.ts";
import { type Command, type Connection, LEDS, type Mode, type Param, PORT, Reporter, type Vsock, commands, defaultState } from "./link.ts";
import { clamp } from "./palette.ts";
import { ModeSwitch } from "./switch.ts";
import { MARGIN, type View, type World } from "./view.ts";
import { Village } from "./village.ts";

export type { Connection, Vsock };

const VIEWS: Record<Mode, (world: World) => View> = {
	raw: (world) => new Board(world),
	scene: (world) => new Village(world),
};

const FRAME_MS = 1000 / 30;
const SLOW_FRAME_MS = 1000 / 20;
/** Time that drawing a frame may take before there is less snow. */
const BUDGET_MS = 3.5;
/**
 * Time that the browser may take after that to bring the frame to the screen.
 * With a GPU it is nothing; without one this thread paints every pixel.
 */
const RENDER_MS = 4;
const REPORT_MS = 3000;
const SHAKE_PAUSE_MS = 350;
/** The change from one view to the other. */
const SWITCH_MS = 900;

/** Seconds in which a value covers most of the way to a new one. */
const EASE: Record<Param, number> = {
	snow: 0.7, wind: 0.9, flake_size: 0.4, speed: 0.4, time_of_day: 0.9, lights: 0.25, twinkle: 0.3,
	star: 0.3, windows: 0.35, snow_cover: 0.9, smoke: 0.8, aurora: 0.9, santa: 0.01,
};
const LED_EASE = 0.045;

class Scene {
	#still = matchMedia("(prefers-reduced-motion: reduce)");
	#world: World = {
		state: defaultState(),
		now: defaultState().values,
		leds: LEDS.map(() => 1),
		time: 0,
		fresh: 1,
		still: this.#still.matches,
		quality: 1,
		dpr: devicePixelRatio,
		side: "left",
	};
	#started = false;
	#gone = false;

	#root = document.createElement("div");
	/** Holds the views, moves in a shake. */
	#stage = document.createElement("div");
	#switch = new ModeSwitch((mode) => this.#tell(`mode ${mode}`));
	#view: View | undefined;
	#mode: Mode | undefined;
	/** The view that the current one is faded in over. */
	#old: View | undefined;
	/** Size of the stage, 0 until it is known. */
	#w = 0;
	#h = 0;

	#last = 0;
	#pending = false;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#cost = 1;
	/** The shortest time to render in the current row of frames, and what follows from it. */
	#render = Infinity;
	#renders = 0;
	#slow = false;
	#frames = 0;
	#reported = -1;
	#reportTimer: ReturnType<typeof setInterval>;
	#lastShake = -Infinity;

	#resize = new ResizeObserver(() => this.#resized());
	#resizeTimer: ReturnType<typeof setTimeout> | undefined;
	#resizedAt = -Infinity;
	#resizeCost = 0;
	#report: (line: string) => void;
	#onGone: () => void;

	/** `gone` is called when somebody else has removed the scene from the page. */
	constructor(background: HTMLElement, report: (line: string) => void, gone: () => void) {
		this.#report = report;
		this.#onGone = gone;
		this.#root.style.cssText = "position:absolute;inset:0;overflow:hidden;opacity:0;cursor:grab;touch-action:none;" +
			"user-select:none;-webkit-user-select:none;background:#14191d;contain:strict";
		this.#root.setAttribute("role", "group");
		this.#stage.style.cssText = `position:absolute;inset:-${MARGIN}px;pointer-events:none`;
		this.#root.append(this.#stage, this.#switch.element);
		if (getComputedStyle(background).position === "static") background.style.position = "relative";
		background.append(this.#root);

		this.#listen();
		this.#resize.observe(this.#root);
		this.#still.addEventListener("change", this.#wake);
		document.addEventListener("visibilitychange", this.#wake);
		this.#reportTimer = setInterval(() => this.#reportFps(), REPORT_MS);
	}

	// ------------------------------------------------------------ control

	apply(command: Command): void {
		const { state } = this.#world;
		switch (command.type) {
			case "set":
				state.values[command.name] = command.value;
				if (command.name === "santa") this.#view?.santa();
				break;
			case "led":
				state.leds[command.index] = command.value;
				break;
			case "count":
				state.counts[command.name] = command.value;
				break;
			case "message":
				state.message = command.text;
				this.#describe();
				break;
			case "mode":
				state.mode = command.mode;
				if (this.#started) this.#show();
				break;
			case "start":
				this.#started = true;
				this.#jump();
				this.#show();
				this.#resized();
				break;
			case "shake":
				this.#shake(command.strength / 100);
				break;
		}
		this.#view?.signal("rx");
		this.#wake();
	}

	/** Say something to the driver. */
	#tell(line: string): void {
		this.#report(line);
		this.#view?.signal("tx");
		this.#wake();
	}

	#describe(): void {
		if (this.#view) this.#root.setAttribute("aria-label", this.#view.describe(this.#world.state.message));
	}

	/** Change to the view of the mode. It is faded in over the old one, which stands still. */
	#show(): void {
		const { mode } = this.#world.state;
		if (mode === this.#mode) return;
		this.#mode = mode;
		this.#switch.show(mode);
		this.#old?.element.remove();
		const old = (this.#old = this.#view);
		const view = (this.#view = VIEWS[mode](this.#world));
		this.#stage.append(view.element);
		this.#describe();
		if (this.#w) {
			view.resize(this.#w, this.#h);
			view.draw(0);
		}
		const done = () => {
			old?.element.remove();
			if (this.#old === old) this.#old = undefined;
		};
		if (!old || this.#still.matches) return done();
		view.element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: SWITCH_MS, easing: "ease-in-out" }).finished.then(done, done);
	}

	/** Fade out and disappear: the driver has closed the link. */
	leave(): void {
		this.#stop();
		this.#view?.off();
		this.#root.style.transition = "opacity .8s ease-in";
		this.#root.style.opacity = "0";
		setTimeout(() => this.#root.remove(), 900);
	}

	/** Disappear at once: another scene takes the place. */
	remove(): void {
		this.#stop();
		this.#root.remove();
	}

	#stop(): void {
		this.#gone = true;
		clearTimeout(this.#timer);
		clearTimeout(this.#resizeTimer);
		clearInterval(this.#reportTimer);
		this.#resize.disconnect();
		this.#still.removeEventListener("change", this.#wake);
		document.removeEventListener("visibilitychange", this.#wake);
	}

	// ------------------------------------------------------------ time

	/** Draw a frame soon, and go on if things move. */
	#wake = (): void => {
		if (this.#pending || this.#gone || !this.#started || document.hidden) return;
		this.#pending = true;
		requestAnimationFrame(this.#frame);
	};

	#frame = (now: number): void => {
		this.#pending = false;
		clearTimeout(this.#timer);
		if (this.#gone) return;
		if (!this.#root.isConnected) {
			this.#stop();
			this.#onGone();
			return;
		}
		const world = this.#world;
		const view = this.#view!;
		if (!this.#w) return;
		const begin = performance.now();
		world.still = this.#still.matches;
		const still = world.still || !view.animated;
		const pause = this.#slow || world.quality < 0.55 ? SLOW_FRAME_MS : FRAME_MS;
		// `now` is the time of the display's frame, which can lie well before
		// this call: then the timer below was too early
		if (!still && now - this.#last < pause - 8) return this.#wake();
		const real = clamp((now - this.#last) / 1000, 0, 0.1);
		this.#last = now;
		if (devicePixelRatio !== world.dpr) this.#resized();

		if (still) this.#jump();
		else this.#ease(real);
		const dt = still ? 0 : (real * world.now.speed) / 100;
		world.time += dt;
		const painted = view.draw(dt);
		// A board that only blinks has no frame rate, and telling it would make it blink
		if (!still) this.#frames++;
		if (this.#root.style.opacity !== "1") {
			this.#root.style.transition = "opacity 1.2s ease-out";
			this.#root.style.opacity = "1";
		}

		if (!painted) {
			const end = performance.now();
			this.#adapt(end - begin, real);
			// Runs after the browser has rendered this frame
			setTimeout(() => this.#rendered(performance.now() - end), 0);
		}
		if (still) {
			if (!view.settled) setTimeout(this.#wake, 60);
			return;
		}
		// Wait with a timer, not by skipping frames of the display: those cost time too
		this.#timer = setTimeout(this.#wake, Math.max(0, pause - (performance.now() - now) - 6));
	};

	#adapt(cost: number, dt: number): void {
		const world = this.#world;
		this.#cost += (cost - this.#cost) * 0.06;
		if (this.#cost > BUDGET_MS) world.quality = Math.max(0.25, world.quality * (1 - 0.35 * dt));
		else if (this.#cost < BUDGET_MS * 0.6) world.quality = Math.min(1, world.quality * (1 + 0.1 * dt));
	}

	#rendered(time: number): void {
		// Linux often runs in between, so only the shortest time says something
		this.#render = Math.min(this.#render, time);
		if (++this.#renders < 15) return;
		if (this.#render > RENDER_MS) this.#slow = true;
		else if (this.#render < RENDER_MS / 2) this.#slow = false;
		this.#render = Infinity;
		this.#renders = 0;
	}

	#reportFps(): void {
		// A board that is not drawn would not notice
		if (!this.#root.isConnected) return this.#wake();
		if (!this.#started) return;
		const fps = Math.round((this.#frames * 1000) / REPORT_MS);
		this.#frames = 0;
		if (fps !== this.#reported) this.#tell(`fps ${fps}`);
		this.#reported = fps;
	}

	/** Move all values towards their targets. */
	#ease(dt: number): void {
		const { state, now, leds } = this.#world;
		for (const name of Object.keys(EASE) as Param[]) {
			const target = state.values[name];
			let way = target - now[name];
			// Around the clock the short way
			if (name === "time_of_day") way = ((way + 2160) % 1440) - 720;
			const next = now[name] + way * (1 - Math.exp(-dt / EASE[name]));
			now[name] = Math.abs(way) < 0.15 ? target : name === "time_of_day" ? (next + 1440) % 1440 : next;
		}
		for (const i of LEDS.keys()) leds[i]! += (state.leds[i]! / 255 - leds[i]!) * (1 - Math.exp(-dt / LED_EASE));
		const snowing = (now.snow / 100) * (now.speed / 100);
		this.#world.fresh = clamp(this.#world.fresh + dt * (0.01 + 0.09 * snowing));
	}

	#jump(): void {
		const world = this.#world;
		world.now = { ...world.state.values };
		world.leds = world.state.leds.map((v) => v / 255);
	}

	// ------------------------------------------------------------ size

	#resized(): void {
		clearTimeout(this.#resizeTimer);
		// While the pane is being dragged to another size, not on every pixel
		const begin = performance.now();
		const wait = this.#resizedAt + Math.max(120, 5 * this.#resizeCost) - begin;
		if (wait > 0) {
			this.#resizeTimer = setTimeout(() => this.#resized(), wait);
			return;
		}
		const w = this.#root.clientWidth + 2 * MARGIN;
		const h = this.#root.clientHeight + 2 * MARGIN;
		if (!this.#started || w < 2 * MARGIN + 20 || h < 2 * MARGIN + 20) return;
		if (this.#w === w && this.#h === h && this.#world.dpr === devicePixelRatio) return;
		this.#world.dpr = devicePixelRatio;
		this.#world.side = this.#root.getBoundingClientRect().left > 8 ? "left" : "top";
		this.#switch.place(this.#world.side, this.#root.clientWidth);
		this.#w = w;
		this.#h = h;
		this.#view!.resize(w, h);
		this.#resizedAt = performance.now();
		this.#resizeCost = this.#resizedAt - begin;
		this.#wake();
	}

	// ------------------------------------------------------------ shaking

	#shake(force: number, at?: [number, number]): void {
		if (!this.#w) return;
		const world = this.#world;
		world.fresh = Math.max(0, world.fresh - force * (at ? 0.15 : 0.9));
		this.#view!.shake(force, at);
		if (at || this.#still.matches || !this.#view!.animated) return;
		// Swing out: compositor only
		const size = 17 * force;
		const steps = [];
		for (let i = 0; i <= 12; i++) {
			const fade = (1 - i / 12) ** 1.6 * Math.min(1, i);
			const x = size * fade * Math.sin(i * 2.2);
			const y = size * 0.5 * fade * Math.cos(i * 2.9);
			steps.push({ transform: `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) rotate(${(force * 0.8 * fade * Math.sin(i * 2.2 + 0.6)).toFixed(2)}deg)` });
		}
		this.#stage.animate(steps, { duration: 500 + 500 * force, easing: "linear" });
	}

	/** A visitor shakes it. */
	#shaken(force: number, at?: [number, number]): void {
		const now = performance.now();
		if (now - this.#lastShake < SHAKE_PAUSE_MS) return;
		this.#lastShake = now;
		this.#shake(force, at);
		this.#tell(`shake ${Math.round(clamp(force, 0.01, 1) * 100)}`);
		this.#wake();
	}

	#listen(): void {
		let grab: { id: number; x: number; y: number; at: number; far: number; fastest: number; shaken: boolean; button: boolean } | undefined;
		let last = { x: 0, y: 0, at: 0, vx: 0, vy: 0 };
		const root = this.#root;
		/** In the pane, 0..1. */
		const place = (e: PointerEvent) => {
			const box = root.getBoundingClientRect();
			return { x: clamp((e.clientX - box.left) / box.width), y: clamp((e.clientY - box.top) / box.height) };
		};
		const stage = (p: { x: number; y: number }): [number, number] => [p.x * root.clientWidth + MARGIN, p.y * root.clientHeight + MARGIN];
		const overButton = (e: PointerEvent) => !!this.#w && this.#view!.button(...stage(place(e)));

		root.addEventListener("pointerdown", (e) => {
			if (!this.#started || grab || e.button !== 0) return;
			const button = overButton(e);
			grab = { id: e.pointerId, x: e.clientX, y: e.clientY, at: e.timeStamp, far: 0, fastest: 0, shaken: false, button };
			last = { x: e.clientX, y: e.clientY, at: e.timeStamp, vx: 0, vy: 0 };
			root.setPointerCapture(e.pointerId);
			if (button) {
				this.#view!.press(true);
				this.#wake();
			} else if (this.#view!.animated) {
				root.style.cursor = "grabbing";
			}
		});
		root.addEventListener("pointermove", (e) => {
			if (!grab) root.style.cursor = overButton(e) ? "pointer" : this.#view?.animated ? "grab" : "default";
			const dt = e.timeStamp - last.at;
			if (e.pointerId !== grab?.id || grab.button || dt < 12) return;
			grab.far = Math.max(grab.far, Math.hypot(e.clientX - grab.x, e.clientY - grab.y));
			if (!this.#view?.animated) return;
			const dx = e.clientX - last.x, dy = e.clientY - last.y;
			const vx = dx / dt, vy = dy / dt;
			const speed = Math.hypot(vx, vy);
			grab.fastest = Math.max(grab.fastest, speed);
			// To and fro is a shake: fast, and in another direction than before
			if (speed > 0.4 && vx * last.vx + vy * last.vy < 0 && Math.hypot(last.vx, last.vy) > 0.2) {
				grab.shaken = true;
				this.#shaken(clamp(speed * 0.35, 0.2, 1));
			}
			if (speed > 0.15) last = { x: e.clientX, y: e.clientY, at: e.timeStamp, vx, vy };
			else Object.assign(last, { x: e.clientX, y: e.clientY, at: e.timeStamp });
			if (this.#still.matches) return;
			this.#view?.push(dx, dy);
			// The globe follows the hand, less and less
			const pull = (d: number) => (MARGIN - 8) * Math.tanh(d / 140);
			this.#stage.style.transition = "none";
			this.#stage.style.transform = `translate(${pull(e.clientX - grab.x).toFixed(1)}px,${pull(e.clientY - grab.y).toFixed(1)}px)`;
		});
		const release = (e: PointerEvent) => {
			if (e.pointerId !== grab?.id) return;
			const { far, fastest, shaken, at, button } = grab;
			grab = undefined;
			if (button) {
				this.#view?.press(false);
				this.#wake();
			} else {
				root.style.cursor = this.#view?.animated ? "grab" : "default";
				this.#stage.style.transition = "transform .5s cubic-bezier(.3,1.7,.5,1)";
				this.#stage.style.transform = "none";
			}
			if (e.type !== "pointerup") return;
			if (button ? overButton(e) : far < 6 && e.timeStamp - at < 600) {
				const p = place(e);
				this.#tell(`click ${Math.round(p.x * 1000)} ${Math.round(p.y * 1000)}`);
				// On the board only the button shakes; the village takes a small push anywhere
				if (button) this.#shaken(0.6);
				else if (this.#view?.animated) this.#shaken(0.3, stage(p));
			} else if (!button && !shaken && far > 40 && this.#view?.animated) {
				this.#shaken(clamp(fastest * 0.3, 0.15, 1));
			}
		};
		root.addEventListener("pointerup", release);
		root.addEventListener("pointercancel", release);
	}
}

/** Show the snow globe behind the windows whenever the guest's driver connects. */
export function attachSnowglobe(vsock: Vsock, background: HTMLElement): void {
	let scene: Scene | undefined;

	async function serve(conn: Connection): Promise<void> {
		const reporter = new Reporter(conn.writable);
		scene?.remove();
		const mine = (scene = new Scene(background, (line) => reporter.send(line), () => conn.close()));
		try {
			for await (const command of commands(conn.readable)) mine.apply(command);
		} catch (e) {
			console.warn(e);
		}
		mine.leave();
		if (scene === mine) scene = undefined;
		conn.close();
	}
	vsock.listen(PORT, (conn) => void serve(conn));
}
