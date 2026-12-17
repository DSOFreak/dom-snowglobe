// SPDX-License-Identifier: MIT
// The scene without Linux: sliders take the place of the driver. Start values
// can be given in the address, e.g. preview.html#snow=90&wind=70&controls=0
import { COUNTS, LEDS, MODES, PARAMS } from "../page/link.ts";
import { type Connection, attachSnowglobe } from "../page/scene.ts";

const controls = document.getElementById("controls")!;
const options = new URLSearchParams(location.hash.slice(1));
// The place of the terminal: the cable of the board comes from there
document.body.style.paddingLeft = `${Number(options.get("terminal") ?? 0)}px`;
controls.hidden = options.get("controls") === "0";

let send = (_line: string) => {};
let connect = () => {};
const log: string[] = [];
/** The driver sends back what it has counted (not with count=0). */
const counts = { shakes: 0, clicks: 0, fps: 0 };

attachSnowglobe({
	listen(_port, onConnection) {
		connect = () => {
			const down = new TransformStream<Uint8Array, Uint8Array>();
			const writer = down.writable.getWriter();
			const encoder = new TextEncoder();
			send = (line) => void writer.write(encoder.encode(`${line}\n`));
			const up = new WritableStream<Uint8Array | string>({
				write(chunk) {
					const text = typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);
					for (const line of text.trim().split("\n")) {
						log.push(line);
						const [name, value] = line.split(" ");
						if (name === "mode") send(`set ${line}`);
						const count = COUNTS.find((c) => c === name || c === `${name}s`);
						if (count && options.get("count") !== "0") send(`count ${count} ${(counts[count] = count === "fps" ? Number(value) : counts[count] + 1)}`);
					}
					console.log(text.trim());
				},
			});
			onConnection({ readable: down.readable, writable: up, close() {} } satisfies Connection);
			send("snowglobe 1");
			for (const input of controls.querySelectorAll("input")) input.dispatchEvent(new Event("input"));
			if (options.has("mode")) send(`set mode ${options.get("mode")}`);
			send("start");
			return () => void writer.close();
		};
	},
}, document.getElementById("background")!);

function control(name: string, type: string, value: string, command: (v: string) => string, min = 0, max = 0): void {
	const label = document.createElement("label");
	const input = document.createElement("input");
	const output = document.createElement("output");
	Object.assign(input, { type, min: String(min), max: String(max) });
	input.value = options.get(name) ?? value;
	input.addEventListener("input", () => {
		output.textContent = type === "range" ? input.value : "";
		send(command(input.value));
	});
	label.append(name, output, input);
	controls.append(label);
}

function button(name: string, action: () => void): void {
	const b = document.createElement("button");
	b.type = "button";
	b.textContent = name;
	b.addEventListener("click", action);
	controls.append(b);
}

let close: unknown;
button("connect", () => (close = connect()));
button("close", () => (close as (() => void) | undefined)?.());
for (const mode of MODES) button(mode, () => send(`set mode ${mode}`));
button("shake", () => send("shake 70"));
control("message", "text", "Merry Christmas", (v) => `set message ${v}`);
for (const [name, [min, max, value]] of Object.entries(PARAMS)) control(name, "range", String(value), (v) => `set ${name} ${v}`, min, max);
for (const led of LEDS) control(led, "range", "255", (v) => `led ${led} ${v}`, 0, 255);
close = connect();
Object.assign(globalThis, { preview: { send: (line: string) => send(line), log, close: () => (close as () => void)(), connect: () => (close = connect()) } });
