// SPDX-License-Identifier: MIT
// The switch beside the board: raw or scene. It only asks. The driver changes
// `mode` and says so, and then the switch moves.

import type { Mode } from "./link.ts";
import type { Side } from "./view.ts";

const FONT = "600 12px ui-monospace,Menlo,Consolas,'DejaVu Sans Mono',monospace";

export class ModeSwitch {
	readonly element = document.createElement("button");
	#raw = document.createElement("span");
	#scene = document.createElement("span");
	#slot = document.createElement("span");
	#knob = document.createElement("span");
	#mode: Mode = "raw";

	constructor(ask: (mode: Mode) => void) {
		const { element } = this;
		element.type = "button";
		element.setAttribute("role", "switch");
		element.setAttribute("aria-label", "Village instead of the circuit board");
		element.title = "/sys/class/snowglobe/globe0/mode";
		element.style.cssText = "position:absolute;z-index:1;display:flex;align-items:center;gap:8px;margin:0;border:0;border-radius:15px;" +
			`height:28px;padding:0 12px;background:rgba(16,21,24,.72);color:#eef2f2;font:${FONT};cursor:pointer;touch-action:manipulation`;
		this.#raw.textContent = "raw";
		this.#scene.textContent = "scene";
		this.#slot.style.cssText = "position:relative;width:34px;height:16px;border-radius:3px;background:#05080a;box-shadow:inset 0 0 0 1px #59636a";
		this.#knob.style.cssText = "position:absolute;top:2px;left:2px;width:14px;height:12px;border-radius:2px;background:#dfe4e6;transition:transform .15s";
		this.#slot.append(this.#knob);
		element.append(this.#raw, this.#slot, this.#scene);
		// The scene behind it would take it for a grab at the globe
		element.addEventListener("pointerdown", (e) => e.stopPropagation());
		element.addEventListener("click", () => ask(this.#mode === "raw" ? "scene" : "raw"));
		this.show("raw");
	}

	show(mode: Mode): void {
		this.#mode = mode;
		const scene = mode === "scene";
		this.element.setAttribute("aria-checked", String(scene));
		this.#knob.style.transform = scene ? "translateX(16px)" : "none";
		this.#raw.style.opacity = scene ? "0.6" : "1";
		this.#scene.style.opacity = scene ? "1" : "0.6";
	}

	/** In the strip that the board leaves free: below it, or above it where the cable is. */
	place(side: Side, width: number): void {
		const { style } = this.element;
		style.display = width < 170 ? "none" : "flex";
		style.right = side === "left" ? "12px" : "4px";
		style.bottom = side === "left" ? "6px" : "auto";
		style.top = side === "left" ? "auto" : "1px";
	}
}
