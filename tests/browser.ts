// SPDX-License-Identifier: MIT
// A headless Chromium driven over the DevTools protocol, without libraries.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class Browser {
	#process: ChildProcess;
	#dir: string;
	#socket!: WebSocket;
	#next = 1;
	#waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
	#session = "";
	/** Console output and uncaught errors of the page. */
	readonly console: string[] = [];

	private constructor(process: ChildProcess, dir: string) {
		this.#process = process;
		this.#dir = dir;
	}

	static async start(flags: string[] = []): Promise<Browser> {
		const dir = mkdtempSync(join(tmpdir(), "snowglobe-"));
		const child = spawn(process.env.CHROMIUM ?? "chromium", [
			"--headless=new", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "--no-first-run",
			"--mute-audio", "--hide-scrollbars", ...flags, "about:blank",
		], { stdio: ["ignore", "ignore", "pipe"] });
		const browser = new Browser(child, dir);
		const url = await new Promise<string>((resolve, reject) => {
			let text = "";
			child.stderr!.on("data", (d) => {
				text += d;
				const m = /DevTools listening on (\S+)/.exec(text);
				if (m) resolve(m[1]!);
			});
			child.on("exit", () => reject(new Error(`chromium ended: ${text}`)));
		});
		browser.#socket = new WebSocket(url);
		await new Promise((resolve) => browser.#socket.addEventListener("open", resolve, { once: true }));
		browser.#socket.addEventListener("message", (e) => browser.#message(JSON.parse(String(e.data))));
		const { targetInfos } = await browser.send("Target.getTargets");
		const page = targetInfos.find((t: any) => t.type === "page");
		browser.#session = (await browser.send("Target.attachToTarget", { targetId: page.targetId, flatten: true })).sessionId;
		await browser.send("Runtime.enable");
		await browser.send("Page.enable");
		return browser;
	}

	#message(m: any): void {
		if (m.id) {
			const w = this.#waiting.get(m.id);
			this.#waiting.delete(m.id);
			if (m.error) w?.reject(new Error(m.error.message));
			else w?.resolve(m.result);
		} else if (m.method === "Runtime.consoleAPICalled") {
			this.console.push(`${m.params.type}: ${m.params.args.map((a: any) => a.value ?? a.description).join(" ")}`);
		} else if (m.method === "Runtime.exceptionThrown") {
			this.console.push(`exception: ${m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text}`);
		}
	}

	send(method: string, params: object = {}): Promise<any> {
		const id = this.#next++;
		return new Promise((resolve, reject) => {
			this.#waiting.set(id, { resolve, reject });
			this.#socket.send(JSON.stringify({ id, method, params, ...(this.#session ? { sessionId: this.#session } : {}) }));
		});
	}

	async size(width: number, height: number, deviceScaleFactor = 1): Promise<void> {
		await this.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor, mobile: false });
	}

	async open(url: string): Promise<void> {
		// A change of the hash alone would not load the page again
		await this.send("Page.navigate", { url: "about:blank" });
		await this.send("Page.navigate", { url });
		await this.until("document.readyState === 'complete' && location.href !== 'about:blank'");
	}

	async eval(expression: string): Promise<any> {
		const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
		if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
		return r.result.value;
	}

	async until(expression: string, ms = 60000): Promise<void> {
		for (const end = Date.now() + ms; Date.now() < end; await sleep(50))
			if (await this.eval(expression).catch(() => false)) return;
		throw new Error(`timeout: ${expression}`);
	}

	async mouse(type: "mousePressed" | "mouseMoved" | "mouseReleased", x: number, y: number): Promise<void> {
		await this.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
	}

	async screenshot(file: string): Promise<void> {
		const { data } = await this.send("Page.captureScreenshot", { format: "png" });
		writeFileSync(file, Buffer.from(data, "base64"));
	}

	async stop(): Promise<void> {
		const ended = new Promise((resolve) => this.#process.once("exit", resolve));
		this.#process.kill();
		await ended;
		rmSync(this.#dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
	}
}
