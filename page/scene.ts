// SPDX-License-Identifier: MIT
// The page side of the snow globe: shows what the driver (driver/snowglobe.c)
// says and tells it when a visitor shakes the globe.
//
//   commands -> State (targets) -> eased values -> scenery | aurora | effects
//
// The page's main thread also runs the Linux that controls this scene, so the
// work per frame is kept small:
//  - What stands still is painted only when it changes, and faded in by the
//    compositor. Only snow, lights and smoke are drawn in every frame.
//  - At most 30 frames per second, 20 without a GPU, less snow on a slow machine.
//  - No frames at all while the page is hidden or with reduced motion.

import { type Command, type Connection, LEDS, type Param, PORT, Reporter, type State, type Vsock, commands, defaultState } from "./link.ts";
import { type Rgb, clamp, css, lerp, mix, palette, smooth } from "./palette.ts";
import { type Layout, type Look, layout, paintScenery } from "./scenery.ts";
import { type Weather, Snow } from "./snow.ts";
import { SLEIGH_HEIGHT, SLEIGH_WIDTH, bulb, curtain, sleigh, spot, starlight } from "./sprites.ts";

export type { Connection, Vsock };

/** The scene is larger than the pane by this much on each side, to have room to move. */
const MARGIN = 26;
const FRAME_MS = 1000 / 30;
const SLOW_FRAME_MS = 1000 / 20;
/** Time that drawing a frame may take before there is less snow. */
const BUDGET_MS = 3.5;
/**
 * Time that the browser may take after that to bring the frame to the screen.
 * With a GPU it is nothing; without one this thread paints every pixel.
 */
const RENDER_MS = 4;
/** Upper limits for the size of the canvases, in pixels. */
const EFFECT_PIXELS = 1.6e6;
const SCENERY_PIXELS = 3.6e6;
const REPORT_MS = 5000;
const SHAKE_PAUSE_MS = 350;

/** Seconds in which a value covers most of the way to a new one. */
const EASE: Record<Param, number> = {
	snow: 0.7, wind: 0.9, flake_size: 0.4, speed: 0.4, time_of_day: 0.9, lights: 0.25, twinkle: 0.3,
	star: 0.3, windows: 0.35, snow_cover: 0.9, smoke: 0.8, aurora: 0.9, santa: 0.01,
};
const LED_EASE = 0.045;
const LED_COLORS: Rgb[] = [[255, 64, 52], [72, 240, 110], [72, 136, 255], [255, 178, 56]];

/** Flight of the sleigh: seconds until the first, between two, and of one. */
const SANTA_FIRST = 4;
const SANTA_PAUSE = 45;
const SANTA_FLIGHT = 13;

type Ctx = CanvasRenderingContext2D;

class Scene {
	#state: State = defaultState();
	#now = { ...this.#state.values };
	#leds = this.#state.leds.map((v) => v / 255);
	#started = false;
	#gone = false;

	#root = document.createElement("div");
	#world = document.createElement("div");
	#veil = document.createElement("div");
	#shade = document.createElement("div");
	/** Two pictures of the scenery: the new one is faded in over the old one. */
	#sceneries = [document.createElement("canvas"), document.createElement("canvas")];
	#auroraCanvas = document.createElement("canvas");
	#effects = document.createElement("canvas");

	#layout!: Layout;
	#ratio = 1;
	#dpr = 1;
	#snow: Snow | undefined;
	#painted: Look | undefined;
	#fading = false;
	#paintCost = 0;
	/** Fresh snow on what is there, 0..1: grows while it snows, falls off in a shake. */
	#fresh = 1;

	#time = 0;
	#last = 0;
	#pending = false;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#quality = 1;
	#cost = 1;
	/** The shortest time to render in the current row of frames, and what follows from it. */
	#render = Infinity;
	#renders = 0;
	#slow = false;
	#frames = 0;
	#reported = -1;
	#reportTimer: ReturnType<typeof setInterval>;
	#auroraAt = 0;
	#santaAt = SANTA_FIRST;
	#santaWay = 1;
	#lastShake = -Infinity;

	#still = matchMedia("(prefers-reduced-motion: reduce)");
	#resize = new ResizeObserver(() => this.#resized());
	#resizeTimer: ReturnType<typeof setTimeout> | undefined;
	#resizedAt = -Infinity;
	#report: (line: string) => void;
	#onGone: () => void;

	#bulbs = LED_COLORS.map(bulb);
	#starlight = starlight();
	#curtain = curtain();
	#puff = spot(64, [214, 220, 236], [[0, 0.6], [0.4, 0.34], [1, 0]]);
	#warm = spot(128, [255, 206, 140], [[0, 0.5], [0.5, 0.17], [1, 0]]);
	#spark = spot(16, [255, 226, 150], [[0, 1], [0.3, 0.8], [1, 0]]);
	#sleighs: HTMLCanvasElement[] = [];

	/** `gone` is called when somebody else has removed the scene from the page. */
	constructor(background: HTMLElement, report: (line: string) => void, gone: () => void) {
		this.#report = report;
		this.#onGone = gone;
		const full = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;";
		this.#root.style.cssText = "position:absolute;inset:0;overflow:hidden;opacity:0;cursor:grab;touch-action:none;" +
			"user-select:none;-webkit-user-select:none;background:#0a1230;contain:strict";
		this.#root.setAttribute("role", "img");
		this.#world.style.cssText = `position:absolute;inset:-${MARGIN}px;pointer-events:none`;
		for (const el of [...this.#sceneries, this.#auroraCanvas, this.#effects, this.#veil]) el.style.cssText = full;
		this.#auroraCanvas.style.height = "50%";
		this.#auroraCanvas.style.bottom = "auto";
		this.#veil.style.opacity = "0";
		this.#shade.style.cssText = full + "background:radial-gradient(115% 95% at 50% 46%,transparent 58%,rgba(3,7,28,.55))";
		const scenery = document.createElement("div");
		// Its own layer, so that fading one picture does not touch the rest
		scenery.style.cssText = `${full}isolation:isolate`;
		scenery.append(...this.#sceneries);
		this.#world.append(scenery, this.#auroraCanvas, this.#veil, this.#effects);
		this.#root.append(this.#world, this.#shade);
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
		switch (command.type) {
			case "set":
				this.#state.values[command.name] = command.value;
				if (command.name === "santa") this.#santaAt = this.#time + 0.5;
				break;
			case "led":
				this.#state.leds[command.index] = command.value;
				break;
			case "message":
				this.#state.message = command.text;
				this.#root.setAttribute("aria-label", `Snow globe with a village in the mountains. The sign says: ${command.text}`);
				break;
			case "start":
				this.#started = true;
				this.#jump();
				this.#santaAt = this.#time + SANTA_FIRST;
				this.#root.style.transition = "opacity 1.2s ease-out";
				this.#resized();
				break;
			case "shake":
				this.#shake(command.strength / 100);
				break;
		}
		this.#wake();
	}

	/** Fade out and disappear: the driver has closed the link. */
	leave(): void {
		this.#stop();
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
		if (!this.#layout) return;
		const begin = performance.now();
		const still = this.#still.matches;
		const pause = this.#slow || this.#quality < 0.55 ? SLOW_FRAME_MS : FRAME_MS;
		// `now` is the time of the display's frame, which can lie well before
		// this call: then the timer below was too early
		if (!still && now - this.#last < pause - 8) return this.#wake();
		const real = clamp((now - this.#last) / 1000, 0, 0.1);
		this.#last = now;
		if (devicePixelRatio !== this.#dpr) this.#resized();

		if (still) this.#jump();
		else this.#ease(real);
		const weather = this.#weather(still ? 0 : real);
		this.#time += weather.dt;
		if (!still) {
			this.#snow!.step(weather);
			if (this.#now.santa && this.#time > this.#santaAt + SANTA_FLIGHT) {
				this.#santaAt = this.#time + SANTA_PAUSE;
				this.#santaWay = -this.#santaWay;
			}
		}

		const painted = this.#paint(still);
		const look = this.#painted!;
		if (still || now - this.#auroraAt > 120) {
			this.#auroraAt = now;
			this.#drawAurora(look);
		}
		const c = this.#effects.getContext("2d")!;
		this.#drawEffects(c, look, weather);
		this.#frames++;

		if (!painted) {
			const end = performance.now();
			this.#adapt(end - begin, real);
			// Runs after the browser has rendered this frame
			setTimeout(() => this.#rendered(performance.now() - end), 0);
		}
		if (still) {
			if (this.#differs(this.#look())) setTimeout(this.#wake, 60);
			return;
		}
		// Wait with a timer, not by skipping frames of the display: those cost time too
		this.#timer = setTimeout(this.#wake, Math.max(0, pause - (performance.now() - now) - 6));
	};

	#adapt(cost: number, dt: number): void {
		this.#cost += (cost - this.#cost) * 0.06;
		if (this.#cost > BUDGET_MS) this.#quality = Math.max(0.25, this.#quality * (1 - 0.35 * dt));
		else if (this.#cost < BUDGET_MS * 0.6) this.#quality = Math.min(1, this.#quality * (1 + 0.1 * dt));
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
		if (!this.#started) return;
		const fps = Math.round((this.#frames * 1000) / REPORT_MS);
		this.#frames = 0;
		if (fps !== this.#reported) this.#report(`fps ${fps}`);
		this.#reported = fps;
	}

	/** Move all values towards their targets. */
	#ease(dt: number): void {
		for (const name of Object.keys(EASE) as Param[]) {
			const target = this.#state.values[name];
			let way = target - this.#now[name];
			// Around the clock the short way
			if (name === "time_of_day") way = ((way + 2160) % 1440) - 720;
			const next = this.#now[name] + way * (1 - Math.exp(-dt / EASE[name]));
			this.#now[name] = Math.abs(way) < 0.15 ? target : name === "time_of_day" ? (next + 1440) % 1440 : next;
		}
		for (const i of LEDS.keys()) this.#leds[i]! += (this.#state.leds[i]! / 255 - this.#leds[i]!) * (1 - Math.exp(-dt / LED_EASE));
		const snowing = (this.#now.snow / 100) * (this.#now.speed / 100);
		this.#fresh = clamp(this.#fresh + dt * (0.01 + 0.09 * snowing));
	}

	#jump(): void {
		this.#now = { ...this.#state.values };
		this.#leds = this.#state.leds.map((v) => v / 255);
	}

	#weather(dt: number): Weather {
		const n = this.#now;
		return {
			dt: (dt * n.speed) / 100,
			time: this.#time,
			snow: n.snow / 100,
			wind: n.wind / 100,
			size: (n.flake_size / 4) ** 0.75,
			quality: this.#quality,
		};
	}

	// ------------------------------------------------------------ size

	#resized(): void {
		clearTimeout(this.#resizeTimer);
		// While the pane is being dragged to another size, not on every pixel
		const wait = this.#resizedAt + 120 - performance.now();
		if (wait > 0) {
			this.#resizeTimer = setTimeout(() => this.#resized(), wait);
			return;
		}
		const w = this.#root.clientWidth + 2 * MARGIN;
		const h = this.#root.clientHeight + 2 * MARGIN;
		if (!this.#started || w < 2 * MARGIN + 20 || h < 2 * MARGIN + 20) return;
		if (this.#layout?.w === w && this.#layout.h === h && this.#dpr === devicePixelRatio) return;
		this.#resizedAt = performance.now();
		this.#dpr = devicePixelRatio;
		const first = !this.#layout;
		this.#layout = layout(w, h);

		this.#ratio = Math.min(this.#dpr, 1.5, Math.sqrt(EFFECT_PIXELS / (w * h)));
		this.#effects.width = Math.round(w * this.#ratio);
		this.#effects.height = Math.round(h * this.#ratio);
		this.#auroraCanvas.width = Math.round(w / 4);
		this.#auroraCanvas.height = Math.round(h / 8);
		const scale = this.#layout.s * 0.82 * this.#ratio;
		this.#sleighs = [sleigh(0, scale), sleigh(1, scale)];

		if (first) {
			this.#snow = new Snow(this.#layout);
			this.#snow.scatter(this.#weather(0));
		} else {
			this.#snow!.resize(this.#layout);
		}
		this.#painted = undefined;
		this.#fading = false;
		this.#wake();
	}

	// ------------------------------------------------------------ scenery

	#look(): Look {
		const n = this.#now;
		const overcast = smooth(0.5, 0.95, n.snow / 100);
		return {
			palette: palette(n.time_of_day, overcast),
			minutes: n.time_of_day,
			cover: (n.snow_cover / 100) * lerp(0.5, 1, this.#fresh),
			windows: n.windows / 100,
			overcast,
			message: this.#state.message,
		};
	}

	#differs(a: Look): boolean {
		const b = this.#painted;
		return !b || a.message !== b.message || a.minutes !== b.minutes && (Math.abs(a.minutes - b.minutes) > 2 || a.minutes === this.#state.values.time_of_day) ||
			Math.abs(a.cover - b.cover) > 0.025 || (a.cover === 0) !== (b.cover === 0) ||
			Math.abs(a.windows - b.windows) > 0.03 || (a.windows !== b.windows && a.windows === this.#state.values.windows / 100) ||
			Math.abs(a.overcast - b.overcast) > 0.04;
	}

	/** Paint the scenery if it has changed. */
	#paint(still: boolean): boolean {
		if (this.#fading) return false;
		const look = this.#look();
		if (!this.#differs(look)) return false;
		const begin = performance.now();
		const first = !this.#painted;
		const { w, h } = this.#layout;
		const [old, next] = this.#sceneries as [HTMLCanvasElement, HTMLCanvasElement];
		const ratio = Math.min(this.#dpr, 2, Math.sqrt(SCENERY_PIXELS / (w * h)));
		const width = Math.round(w * ratio), height = Math.round(h * ratio);
		if (next.width !== width || next.height !== height) {
			next.width = width;
			next.height = height;
		}
		const c = next.getContext("2d", { alpha: false })!;
		c.setTransform(width / w, 0, 0, height / h, 0, 0);
		paintScenery(c, this.#layout, look);
		this.#painted = look;

		const p = look.palette;
		this.#veil.style.background = `linear-gradient(${css(mix(p.mid, p.low, 0.5))},${css(mix(p.low, p.snow, 0.4))})`;
		this.#shade.style.opacity = String(lerp(0.25, 1, p.night));

		next.style.zIndex = "1";
		old.style.zIndex = "0";
		this.#sceneries.reverse();
		this.#paintCost = lerp(this.#paintCost || performance.now() - begin, performance.now() - begin, 0.5);
		if (first || still) {
			this.#root.style.opacity = "1";
		} else {
			// The longer it takes to paint, the less often
			this.#fading = true;
			const done = () => void (this.#fading = false);
			next.animate([{ opacity: 0 }, { opacity: 1 }], { duration: clamp(this.#paintCost * 14, 160, 600) }).finished.then(done, done);
		}
		return true;
	}

	// ------------------------------------------------------------ what moves

	#drawAurora(look: Look): void {
		const canvas = this.#auroraCanvas;
		const c = canvas.getContext("2d")!;
		const level = (this.#now.aurora / 100) * smooth(0.6, 1, look.palette.night) * (1 - look.overcast);
		const shown = canvas.style.visibility !== "hidden";
		if (level < 0.01) {
			if (shown) canvas.style.visibility = "hidden";
			return;
		}
		if (!shown) canvas.style.visibility = "visible";
		const { width: w, height: h } = canvas;
		const t = this.#time;
		c.setTransform(1, 0, 0, 1, 0, 0);
		c.clearRect(0, 0, w, h);
		for (const [base, pace, strength] of [[0.6, 0.11, 0.85], [0.82, -0.07, 0.5]] as const) {
			for (let x = 0; x < w; x += 2) {
				const u = (x / w) * 6.283;
				const fold = Math.sin(u * 0.8 + t * pace) * 0.15 + Math.sin(u * 2.1 - t * pace * 1.6 + 1) * 0.05;
				const bright = 0.5 + 0.3 * Math.sin(u * 1.4 + t * pace * 2.2 + base * 9) + 0.2 * Math.sin(u * 6.5 - t * 0.4) * Math.sin(u * 2.7 + t * 0.21);
				const tall = h * (0.34 + 0.26 * bright);
				c.globalAlpha = clamp(bright * bright * strength * level);
				c.drawImage(this.#curtain, x, h * (base + fold) - tall, 2, tall);
			}
		}
		// The mountains stand in front of it
		c.globalAlpha = 1;
		c.globalCompositeOperation = "destination-out";
		c.setTransform(w / this.#layout.w, 0, 0, h / (this.#layout.h / 2), 0, 0);
		for (const mountain of this.#layout.mountains) {
			c.beginPath();
			for (const [x, y] of mountain.outline) c.lineTo(x, y);
			c.fill();
		}
		c.globalCompositeOperation = "source-over";
	}

	#drawEffects(c: Ctx, look: Look, weather: Weather): void {
		const { w, h } = this.#layout;
		const storm = smooth(0.4, 1, weather.snow) * (0.22 + 0.33 * Math.abs(weather.wind));
		const veil = storm.toFixed(2);
		if (this.#veil.style.opacity !== veil) this.#veil.style.opacity = veil;

		c.setTransform(this.#ratio, 0, 0, this.#ratio, 0, 0);
		c.clearRect(0, 0, w, h);
		this.#drawStars(c, look);
		if (this.#now.santa) this.#drawSanta(c);
		this.#drawSmoke(c, look, weather.wind);
		this.#drawLights(c, look);
		this.#snow!.draw(c, weather, this.#ratio);
	}

	#drawStars(c: Ctx, look: Look): void {
		const seen = smooth(0.8, 1, look.palette.night) * (1 - look.overcast);
		if (seen < 0.05 || this.#still.matches) return;
		for (let i = 0; i < this.#layout.stars.length; i += 11) {
			const star = this.#layout.stars[i]!;
			c.globalAlpha = seen * Math.max(0, Math.sin(this.#time * 0.9 + i)) ** 3;
			const r = 2.6;
			if (star.y < this.#layout.h * 0.3) c.drawImage(this.#spark, star.x - r, star.y - r, 2 * r, 2 * r);
		}
		c.globalAlpha = 1;
	}

	#drawSanta(c: Ctx): void {
		const t = (this.#time - this.#santaAt) / SANTA_FLIGHT;
		if (t < 0 || t > 1) return;
		const { w, h, s } = this.#layout;
		const size = s * 0.82;
		const width = SLEIGH_WIDTH * size, height = SLEIGH_HEIGHT * size;
		const path = (u: number): [number, number] => [lerp(-width, w + width, u), h * (0.3 - 0.17 * Math.sin(Math.PI * u)) + 5 * s * Math.sin(u * 40)];
		c.save();
		if (this.#santaWay < 0) {
			c.translate(w, 0);
			c.scale(-1, 1);
		}
		// A trail of sparks that fall and go out
		for (let i = 0; i < 26; i++) {
			const u = t - 0.006 - i * 0.0075;
			const [x, y] = path(u);
			const r = s * (3.6 - i * 0.09) * (0.6 + 0.4 * Math.sin(i * 5 + this.#time * 9));
			c.globalAlpha = (1 - i / 26) * 0.85;
			c.drawImage(this.#spark, x - width * 0.45 + 5 * s * Math.sin(i * 3), y + (i * 0.8 + 8 * Math.cos(i * 7)) * s, 2 * r, 2 * r);
		}
		c.globalAlpha = 1;
		const [x, y] = path(t);
		const [, ahead] = path(t + 0.01);
		c.translate(x, y);
		c.rotate(Math.atan2(ahead - y, 0.01 * (w + 2 * width)) * 0.7);
		c.drawImage(this.#sleighs[Math.floor(this.#time * 4.5) % 2]!, -width / 2, -height / 2, width, height);
		c.restore();
	}

	#drawSmoke(c: Ctx, look: Look, wind: number): void {
		const amount = this.#now.smoke / 100;
		if (amount < 0.01) return;
		const { s, chimney } = this.#layout;
		const count = 15;
		const strength = amount ** 0.7 * lerp(0.62, 0.42, look.palette.night);
		for (let i = 0; i < count; i++) {
			const age = (this.#time * 0.13 + i / count) % 1;
			const puff = Math.floor(this.#time * 0.13 + i / count) * 7 + i;
			const x = chimney[0] + s * (2 + wind * 230 * age ** 1.35 + (10 + 16 * age) * Math.sin(puff * 2.4 + age * 5) * age);
			const y = chimney[1] - s * (190 - 90 * Math.abs(wind)) * age ** 0.8;
			const r = s * (6 + 40 * age) * (0.75 + 0.45 * amount);
			c.globalAlpha = strength * Math.min(1, age * 9) * (1 - age) ** 1.3;
			c.drawImage(this.#puff, x - r, y - r, 2 * r, 2 * r);
		}
		c.globalAlpha = 1;
	}

	#drawLights(c: Ctx, look: Look): void {
		const { s, bulbs, tree, treeHeight, star } = this.#layout;
		const dark = lerp(0.6, 1, look.palette.night);
		const still = this.#still.matches;
		const twinkle = still ? 0 : this.#now.twinkle / 100;
		const power = this.#now.lights / 100;
		const leds = this.#leds;
		c.globalCompositeOperation = "lighter";
		const shine = (power * (leds[0]! + leds[1]! + leds[2]! + leds[3]!)) / 4;
		if (shine > 0.01) {
			const r = treeHeight * 0.62;
			c.globalAlpha = 0.42 * shine * look.palette.night;
			c.drawImage(this.#warm, tree[0] - r, tree[1] - treeHeight * 0.42 - r, 2 * r, 2 * r);
		}
		for (const b of bulbs) {
			const wave = 0.5 + 0.5 * Math.sin(this.#time * (1.4 + (b.phase % 1)) + b.phase);
			const level = power * leds[b.chain]! * (1 - twinkle * wave * wave);
			if (level < 0.01) continue;
			const r = s * 17 * (0.75 + 0.25 * level);
			c.globalAlpha = level * dark;
			c.drawImage(this.#bulbs[b.chain]!, b.x - r, b.y - r, 2 * r, 2 * r);
		}
		const bright = (this.#now.star / 100) * (still ? 1 : 0.88 + 0.12 * Math.sin(this.#time * 1.9));
		if (bright > 0.01) {
			const r = s * 62 * (0.8 + 0.2 * bright);
			c.globalAlpha = bright * dark;
			c.drawImage(this.#starlight, star[0] - r, star[1] - r, 2 * r, 2 * r);
		}
		c.globalAlpha = 1;
		c.globalCompositeOperation = "source-over";
	}

	// ------------------------------------------------------------ shaking

	#shake(force: number, at?: [number, number]): void {
		if (!this.#snow) return;
		this.#fresh = Math.max(0, this.#fresh - force * (at ? 0.15 : 0.9));
		if (this.#still.matches) {
			this.#snow.scatter(this.#weather(0));
			return;
		}
		this.#snow.shake(force, at);
		if (at) return;
		// Swing out: compositor only
		const size = 17 * force;
		const steps = [];
		for (let i = 0; i <= 12; i++) {
			const fade = (1 - i / 12) ** 1.6 * Math.min(1, i);
			const x = size * fade * Math.sin(i * 2.2);
			const y = size * 0.5 * fade * Math.cos(i * 2.9);
			steps.push({ transform: `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) rotate(${(force * 0.8 * fade * Math.sin(i * 2.2 + 0.6)).toFixed(2)}deg)` });
		}
		this.#world.animate(steps, { duration: 500 + 500 * force, easing: "linear" });
	}

	/** A visitor shakes it. */
	#shaken(force: number, at?: [number, number]): void {
		const now = performance.now();
		if (now - this.#lastShake < SHAKE_PAUSE_MS) return;
		this.#lastShake = now;
		this.#shake(force, at);
		this.#report(`shake ${Math.round(clamp(force, 0.01, 1) * 100)}`);
		this.#wake();
	}

	#listen(): void {
		let grab: { id: number; x: number; y: number; at: number; far: number; fastest: number; shaken: boolean } | undefined;
		let last = { x: 0, y: 0, at: 0, vx: 0, vy: 0 };
		const root = this.#root;

		root.addEventListener("pointerdown", (e) => {
			if (!this.#started || grab || e.button !== 0) return;
			grab = { id: e.pointerId, x: e.clientX, y: e.clientY, at: e.timeStamp, far: 0, fastest: 0, shaken: false };
			last = { x: e.clientX, y: e.clientY, at: e.timeStamp, vx: 0, vy: 0 };
			root.setPointerCapture(e.pointerId);
			root.style.cursor = "grabbing";
		});
		root.addEventListener("pointermove", (e) => {
			const dt = e.timeStamp - last.at;
			if (e.pointerId !== grab?.id || dt < 12) return;
			const dx = e.clientX - last.x, dy = e.clientY - last.y;
			const vx = dx / dt, vy = dy / dt;
			const speed = Math.hypot(vx, vy);
			grab.far = Math.max(grab.far, Math.hypot(e.clientX - grab.x, e.clientY - grab.y));
			grab.fastest = Math.max(grab.fastest, speed);
			// To and fro is a shake: fast, and in another direction than before
			if (speed > 0.4 && vx * last.vx + vy * last.vy < 0 && Math.hypot(last.vx, last.vy) > 0.2) {
				grab.shaken = true;
				this.#shaken(clamp(speed * 0.35, 0.2, 1));
			}
			if (speed > 0.15) last = { x: e.clientX, y: e.clientY, at: e.timeStamp, vx, vy };
			else Object.assign(last, { x: e.clientX, y: e.clientY, at: e.timeStamp });
			if (this.#still.matches) return;
			this.#snow?.push(dx * 2.5, dy * 2.5);
			// The globe follows the hand, less and less
			const pull = (d: number) => (MARGIN - 8) * Math.tanh(d / 140);
			this.#world.style.transition = "none";
			this.#world.style.transform = `translate(${pull(e.clientX - grab.x).toFixed(1)}px,${pull(e.clientY - grab.y).toFixed(1)}px)`;
		});
		const release = (e: PointerEvent) => {
			if (e.pointerId !== grab?.id) return;
			const { far, fastest, shaken, at } = grab;
			grab = undefined;
			root.style.cursor = "grab";
			this.#world.style.transition = "transform .5s cubic-bezier(.3,1.7,.5,1)";
			this.#world.style.transform = "none";
			if (e.type !== "pointerup") return;
			if (far < 6 && e.timeStamp - at < 600) {
				const box = root.getBoundingClientRect();
				const x = clamp((e.clientX - box.left) / box.width), y = clamp((e.clientY - box.top) / box.height);
				this.#report(`click ${Math.round(x * 1000)} ${Math.round(y * 1000)}`);
				this.#shaken(0.3, [x * box.width + MARGIN, y * box.height + MARGIN]);
			} else if (!shaken && far > 40) {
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
