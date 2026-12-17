// SPDX-License-Identifier: MIT
// The globe as a village in the mountains (mode "scene").
//
//   World (eased values) -> scenery | aurora | effects
//
// What stands still is painted only when it changes, and faded in by the
// compositor. Only snow, lights and smoke are drawn in every frame.

import { type Rgb, clamp, css, lerp, mix, palette, smooth } from "./palette.ts";
import { type Layout, type Look, layout, paintScenery } from "./scenery.ts";
import { type Weather, Snow } from "./snow.ts";
import { SLEIGH_HEIGHT, SLEIGH_WIDTH, bulb, curtain, sleigh, spot, starlight } from "./sprites.ts";
import type { View, World } from "./view.ts";

/** Upper limits for the size of the canvases, in pixels. */
const EFFECT_PIXELS = 1.6e6;
const SCENERY_PIXELS = 3.6e6;
const LED_COLORS: Rgb[] = [[255, 64, 52], [72, 240, 110], [72, 136, 255], [255, 178, 56]];

/** Flight of the sleigh: seconds until the first, between two, and of one. */
const SANTA_FIRST = 4;
const SANTA_PAUSE = 45;
const SANTA_FLIGHT = 13;

type Ctx = CanvasRenderingContext2D;

export class Village implements View {
	readonly element = document.createElement("div");
	#world: World;
	#veil = document.createElement("div");
	#shade = document.createElement("div");
	/** Two pictures of the scenery: the new one is faded in over the old one. */
	#sceneries = [document.createElement("canvas"), document.createElement("canvas")];
	#auroraCanvas = document.createElement("canvas");
	#effects = document.createElement("canvas");

	#layout!: Layout;
	#ratio = 1;
	#snow: Snow | undefined;
	#painted: Look | undefined;
	#fading = false;
	#paintCost = 0;
	#sinceAurora = Infinity;
	#santaAt: number;
	#santaWay = 1;

	#bulbs = LED_COLORS.map(bulb);
	#starlight = starlight();
	#curtain = curtain();
	#puff = spot(64, [214, 220, 236], [[0, 0.6], [0.4, 0.34], [1, 0]]);
	#warm = spot(128, [255, 206, 140], [[0, 0.5], [0.5, 0.17], [1, 0]]);
	#spark = spot(16, [255, 226, 150], [[0, 1], [0.3, 0.8], [1, 0]]);
	#sleighs: HTMLCanvasElement[] = [];

	constructor(world: World) {
		this.#world = world;
		this.#santaAt = world.time + SANTA_FIRST;
		const full = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;";
		this.element.style.cssText = `${full}background:#0a1230`;
		for (const el of [...this.#sceneries, this.#auroraCanvas, this.#effects, this.#veil]) el.style.cssText = full;
		this.#auroraCanvas.style.height = "50%";
		this.#auroraCanvas.style.bottom = "auto";
		this.#veil.style.opacity = "0";
		this.#shade.style.cssText = full + "background:radial-gradient(115% 95% at 50% 46%,transparent 58%,rgba(3,7,28,.55))";
		const scenery = document.createElement("div");
		// Its own layer, so that fading one picture does not touch the rest
		scenery.style.cssText = `${full}isolation:isolate`;
		scenery.append(...this.#sceneries);
		this.element.append(scenery, this.#auroraCanvas, this.#veil, this.#effects, this.#shade);
	}

	describe(message: string): string {
		return `Snow globe with a village in the mountains. The sign says: ${message}`;
	}

	draw(dt: number): boolean {
		const world = this.#world;
		const weather = this.#weather(dt);
		if (!world.still) {
			this.#snow!.step(weather);
			if (world.now.santa && world.time > this.#santaAt + SANTA_FLIGHT) {
				this.#santaAt = world.time + SANTA_PAUSE;
				this.#santaWay = -this.#santaWay;
			}
		}
		const painted = this.#paint();
		const look = this.#painted!;
		this.#sinceAurora += dt;
		if (world.still || this.#sinceAurora > 0.12) {
			this.#sinceAurora = 0;
			this.#drawAurora(look);
		}
		this.#drawEffects(this.#effects.getContext("2d")!, look, weather);
		return painted;
	}

	readonly animated = true;
	get settled(): boolean {
		return !this.#differs(this.#look());
	}

	santa(): void {
		this.#santaAt = this.#world.time + 0.5;
	}

	shake(force: number, at?: [number, number]): void {
		if (this.#world.still) this.#snow?.scatter(this.#weather(0));
		else this.#snow?.shake(force, at);
	}

	push(dx: number, dy: number): void {
		this.#snow?.push(dx * 2.5, dy * 2.5);
	}

	button(): boolean {
		return false;
	}
	press(): void {}
	signal(): void {}
	off(): void {}

	#weather(dt: number): Weather {
		const n = this.#world.now;
		return {
			dt: (dt * n.speed) / 100,
			time: this.#world.time,
			snow: n.snow / 100,
			wind: n.wind / 100,
			size: (n.flake_size / 4) ** 0.75,
			quality: this.#world.quality,
		};
	}

	resize(w: number, h: number): void {
		const first = !this.#layout;
		this.#layout = layout(w, h);
		this.#ratio = Math.min(this.#world.dpr, 1.5, Math.sqrt(EFFECT_PIXELS / (w * h)));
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
	}

	// ------------------------------------------------------------ scenery

	#look(): Look {
		const n = this.#world.now;
		const overcast = smooth(0.5, 0.95, n.snow / 100);
		return {
			palette: palette(n.time_of_day, overcast),
			minutes: n.time_of_day,
			cover: (n.snow_cover / 100) * lerp(0.5, 1, this.#world.fresh),
			windows: n.windows / 100,
			overcast,
			message: this.#world.state.message,
		};
	}

	#differs(a: Look): boolean {
		const b = this.#painted;
		return !b || a.message !== b.message || a.minutes !== b.minutes && (Math.abs(a.minutes - b.minutes) > 2 || a.minutes === this.#world.state.values.time_of_day) ||
			Math.abs(a.cover - b.cover) > 0.025 || (a.cover === 0) !== (b.cover === 0) ||
			Math.abs(a.windows - b.windows) > 0.03 || (a.windows !== b.windows && a.windows === this.#world.state.values.windows / 100) ||
			Math.abs(a.overcast - b.overcast) > 0.04;
	}

	/** Paint the scenery if it has changed. */
	#paint(): boolean {
		if (this.#fading) return false;
		const look = this.#look();
		if (!this.#differs(look)) return false;
		const begin = performance.now();
		const first = !this.#painted;
		const { w, h } = this.#layout;
		const [old, next] = this.#sceneries as [HTMLCanvasElement, HTMLCanvasElement];
		const ratio = Math.min(this.#world.dpr, 2, Math.sqrt(SCENERY_PIXELS / (w * h)));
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
		if (!first && !this.#world.still) {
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
		const level = (this.#world.now.aurora / 100) * smooth(0.6, 1, look.palette.night) * (1 - look.overcast);
		const shown = canvas.style.visibility !== "hidden";
		if (level < 0.01) {
			if (shown) canvas.style.visibility = "hidden";
			return;
		}
		if (!shown) canvas.style.visibility = "visible";
		const { width: w, height: h } = canvas;
		const t = this.#world.time;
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
		if (this.#world.now.santa) this.#drawSanta(c);
		this.#drawSmoke(c, look, weather.wind);
		this.#drawLights(c, look);
		this.#snow!.draw(c, weather, this.#ratio);
	}

	#drawStars(c: Ctx, look: Look): void {
		const seen = smooth(0.8, 1, look.palette.night) * (1 - look.overcast);
		if (seen < 0.05 || this.#world.still) return;
		for (let i = 0; i < this.#layout.stars.length; i += 11) {
			const star = this.#layout.stars[i]!;
			c.globalAlpha = seen * Math.max(0, Math.sin(this.#world.time * 0.9 + i)) ** 3;
			const r = 2.6;
			if (star.y < this.#layout.h * 0.3) c.drawImage(this.#spark, star.x - r, star.y - r, 2 * r, 2 * r);
		}
		c.globalAlpha = 1;
	}

	#drawSanta(c: Ctx): void {
		const t = (this.#world.time - this.#santaAt) / SANTA_FLIGHT;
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
			const r = s * (3.6 - i * 0.09) * (0.6 + 0.4 * Math.sin(i * 5 + this.#world.time * 9));
			c.globalAlpha = (1 - i / 26) * 0.85;
			c.drawImage(this.#spark, x - width * 0.45 + 5 * s * Math.sin(i * 3), y + (i * 0.8 + 8 * Math.cos(i * 7)) * s, 2 * r, 2 * r);
		}
		c.globalAlpha = 1;
		const [x, y] = path(t);
		const [, ahead] = path(t + 0.01);
		c.translate(x, y);
		c.rotate(Math.atan2(ahead - y, 0.01 * (w + 2 * width)) * 0.7);
		c.drawImage(this.#sleighs[Math.floor(this.#world.time * 4.5) % 2]!, -width / 2, -height / 2, width, height);
		c.restore();
	}

	#drawSmoke(c: Ctx, look: Look, wind: number): void {
		const amount = this.#world.now.smoke / 100;
		if (amount < 0.01) return;
		const { s, chimney } = this.#layout;
		const count = 15;
		const strength = amount ** 0.7 * lerp(0.62, 0.42, look.palette.night);
		for (let i = 0; i < count; i++) {
			const age = (this.#world.time * 0.13 + i / count) % 1;
			const puff = Math.floor(this.#world.time * 0.13 + i / count) * 7 + i;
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
		const still = this.#world.still;
		const twinkle = still ? 0 : this.#world.now.twinkle / 100;
		const power = this.#world.now.lights / 100;
		const leds = this.#world.leds;
		c.globalCompositeOperation = "lighter";
		const shine = (power * (leds[0]! + leds[1]! + leds[2]! + leds[3]!)) / 4;
		if (shine > 0.01) {
			const r = treeHeight * 0.62;
			c.globalAlpha = 0.42 * shine * look.palette.night;
			c.drawImage(this.#warm, tree[0] - r, tree[1] - treeHeight * 0.42 - r, 2 * r, 2 * r);
		}
		for (const b of bulbs) {
			const wave = 0.5 + 0.5 * Math.sin(this.#world.time * (1.4 + (b.phase % 1)) + b.phase);
			const level = power * leds[b.chain]! * (1 - twinkle * wave * wave);
			if (level < 0.01) continue;
			const r = s * 17 * (0.75 + 0.25 * level);
			c.globalAlpha = level * dark;
			c.drawImage(this.#bulbs[b.chain]!, b.x - r, b.y - r, 2 * r, 2 * r);
		}
		const bright = (this.#world.now.star / 100) * (still ? 1 : 0.88 + 0.12 * Math.sin(this.#world.time * 1.9));
		if (bright > 0.01) {
			const r = s * 62 * (0.8 + 0.2 * bright);
			c.globalAlpha = bright * dark;
			c.drawImage(this.#starlight, star[0] - r, star[1] - r, 2 * r, 2 * r);
		}
		c.globalAlpha = 1;
		c.globalCompositeOperation = "source-over";
	}
}
