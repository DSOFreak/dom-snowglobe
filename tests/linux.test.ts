// SPDX-License-Identifier: MIT
// Driver, tool and scene together: the HTML file of meta-mueller-embedded in
// Chromium.
//
//   HTML=/path/to/mueller-embedded-dom-image.html node --test tests/linux.test.ts
//
// SHOTS=DIR keeps pictures. WAIT_ATTR=FILE is tests/wait-attr.c compiled for the
// guest; without it the test of poll() is skipped.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { Browser, Guest, sleep } from "./browser.ts";

const html = resolve(process.env.HTML!);
const G = "/sys/class/snowglobe/globe0";
const dir = mkdtempSync(join(tmpdir(), "snowglobe-test-"));
let browser: Browser;
let guest: Guest;

const shot = async (name: string) => process.env.SHOTS && browser.screenshot(join(process.env.SHOTS, `${name}.png`));
const scene = (expression: string) => browser.eval(`(() => {
	const scene = document.querySelector(".background > [role=group]");
	return ${expression};
})()`);
/** Wait until a command in the guest prints this. */
async function until(command: string, expected: string) {
	let got = "";
	for (let i = 0; i < 100; i++, await sleep(50)) if ((got = await guest.run(command)) === expected) return;
	assert.equal(got, expected, command);
}

before(async () => {
	browser = await Browser.start();
	await browser.size(1400, 850);
	guest = new Guest(browser);
});
after(async () => {
	await browser?.stop();
	rmSync(dir, { recursive: true });
});

/** The page without the scene: the test plays its part, on the same port. */
test("the driver alone", async (t) => {
	const file = join(dir, "no-scene.html");
	const text = readFileSync(html, "latin1");
	const script = text.lastIndexOf("<script>");
	assert.match(text.slice(script), /\b7001\b/);
	writeFileSync(file, text.slice(0, script) + text.slice(script).replace(/\b7001\b/g, "7991"), "latin1");
	await browser.open(`file://${file}`);
	await guest.boot();

	await t.test("boots with the globe on although nobody listens", async () => {
		assert.equal(await guest.run(`cat ${G}/enable ${G}/connected`), "1\n0");
		assert.match(await guest.run(`echo 5 > ${G}/shake`), /not connected/);
		await guest.run(`echo 77 > ${G}/snow; echo 'Grüezi ❄' > ${G}/message`);
	});

	await browser.eval(`void Object.assign(globalThis, {
		links: [], text: "",
		serve(read = true) {
			globalThis.listener = ioDom.vm.vsock.listen(7001, async (conn) => {
				links.push(conn);
				globalThis.text = "";
				const decoder = new TextDecoder();
				try {
					if (read) for await (const data of conn.readable) globalThis.text += decoder.decode(data, { stream: true });
				} catch {} // a reset
			});
		},
		async say(text) { const w = links.at(-1).writable.getWriter(); await w.write(text); w.releaseLock(); },
	})`);

	await t.test("connects later and sends the complete state", async () => {
		await browser.eval("serve()");
		await browser.until("text.endsWith('start\\n')", 15000);
		const lines = (await browser.eval("text")).trim().split("\n");
		assert.equal(lines[0], "snowglobe 1");
		assert.equal(lines.at(-1), "start");
		assert.ok(lines.includes("set snow 77"));
		assert.ok(lines.includes("set message Grüezi ❄"));
		assert.ok(lines.includes("led amber 255"));
		assert.ok(lines.includes("set mode raw"));
		assert.ok(lines.includes("count shakes 0"));
		assert.equal(lines.length, 1 + 13 + 4 + 3 + 1 + 1 + 1);
		await until(`cat ${G}/connected`, "1");
	});

	await t.test("sends only changes, and the newest value", async () => {
		await browser.eval("globalThis.text = ''");
		await guest.run(`echo 77 > ${G}/snow; echo 12 > ${G}/snow; echo 101 > ${G}/snow; echo 40 > ${G}/shake`);
		await browser.until("text.includes('shake')");
		assert.equal(await browser.eval("text"), "set snow 12\nshake 40\n");
	});

	await t.test("the mode, and back with reset", async () => {
		await browser.eval("globalThis.text = ''");
		await guest.run(`echo scene > ${G}/mode; echo scene > ${G}/mode`);
		await browser.until("text !== ''");
		assert.equal(await browser.eval("text"), "set mode scene\n");
		assert.equal(await guest.run(`cat ${G}/mode; echo 1 > ${G}/reset; cat ${G}/mode`), "raw [scene]\n[raw] scene");
		await browser.until("text.includes('set mode raw\\n')");
		await guest.run(`echo 12 > ${G}/snow`);
	});

	await t.test("counts events, also in pieces, and ignores the rest", async () => {
		await browser.eval(`say("shake 50\\nclick 500 500\\nfps 24\\nsha")`);
		await browser.eval(`say("ke 1\\n")`);
		await browser.eval(`say("shake 0\\nshake 101\\nshake\\nshake 5 5\\nshake 9999999999999\\nclick 1\\nclick 1001 5\\nfps -1\\n\\n" + "shake 5 ".repeat(20000) + "\\n" + "\\0shake 5\\n")`);
		await browser.eval(`say("click 0 1000\\n")`);
		await until(`cat ${G}/shakes ${G}/clicks ${G}/fps`, "2\n2\n24");
		// The page gets the numbers back, for its displays
		for (const line of ["count shakes 2", "count clicks 2", "count fps 24"]) await browser.until(`text.includes(${JSON.stringify(`${line}\n`)})`);
	});

	await t.test("the page can ask for a mode, and gets it from the driver", async () => {
		await browser.eval(`text = ""; say("mode nonsense\\nmode\\nmode scene x\\nmode raw\\nmode scene\\n")`);
		await until(`cat ${G}/mode`, "raw [scene]");
		await browser.until("text.includes('set mode scene\\n')");
		assert.equal(await browser.eval("text"), "set mode scene\n");
		await browser.eval(`say("mode raw\\n")`);
		await until(`cat ${G}/mode`, "[raw] scene");
	});

	await t.test("survives a flood from the page", async () => {
		await browser.eval(`say("shake 5\\n".repeat(20000))`);
		await until(`cat ${G}/shakes`, "20002");
	});

	await t.test("connects again when the page closes the link", async () => {
		for (const how of ["close", "reset"]) {
			const before = await browser.eval("links.length");
			await browser.eval(`links.at(-1).${how}()`);
			await browser.until(`links.length > ${before} && text.endsWith('start\\n')`, 5000);
			assert.match(await browser.eval("text"), /^set snow 12$/m);
		}
	});

	await t.test("a page that does not read blocks nobody", async () => {
		await browser.eval("listener.close(); links.at(-1).close(); serve(false)");
		await until(`cat ${G}/connected`, "1");
		const t0 = Date.now();
		await guest.run(`i=0; while [ $i -lt 6000 ]; do i=$((i + 1)); echo $((i % 100)) > ${G}/snow; done`);
		assert.ok(Date.now() - t0 < 30000);
		await guest.run(`echo 0 > ${G}/enable`);
		await until(`cat ${G}/connected`, "0");
	});

	await t.test("off means no link and no attempts", async () => {
		await browser.eval("listener.close(); links.length = 0; serve()");
		await sleep(1500);
		assert.equal(await browser.eval("links.length"), 0);
		await guest.run(`echo 1 > ${G}/enable`);
		await browser.until("links.length === 1", 2000);
		await guest.run(`echo 0 > ${G}/enable`);
		await until(`cat ${G}/connected`, "0");
	});

	await t.test("leaves no complaints in the kernel log", async () => {
		assert.equal(await guest.run("dmesg | grep -iE 'warn|bug|oops|hung|snowglobe.*(fail|error)'"), "");
		assert.match(await guest.run("dmesg | grep globe0"), /snow globe on port 7001/);
	});
	// A cycle parks every kernel thread; it names the one that does not
	await t.test("does not keep the kernel from parking", async () => {
		await guest.run(`echo 1 > ${G}/enable; sleep 1; echo 1 > /proc/kwpark; sleep 1`);
		assert.match(await guest.run("cat /proc/kwpark"), /result 0 .*blocker -/);
	});
});

test("the init script has switched the globe on", async () => {
	await browser.open(`file://${html}`);
	await guest.boot();
	await until(`cat ${G}/connected`, "1");
	assert.equal(await scene("scene.querySelectorAll('canvas').length"), 2);
	assert.match(await scene("scene.getAttribute('aria-label')"), /circuit board/);
	assert.match(await scene("scene.getAttribute('aria-label')"), /Merry Christmas/);
	assert.equal(await guest.run("/etc/init.d/snowglobe status"), "snowglobe is on");
	await sleep(1500);
	await shot("linux-boot");
});

test("all attributes, bad values, concurrent writers (driver.sh)", async () => {
	await guest.put("/tmp/driver.sh", readFileSync(join(import.meta.dirname, "driver.sh")));
	const out = await guest.run("sh /tmp/driver.sh", 180000);
	assert.match(out, /driver.sh: 0 failed/, out.split("\n").filter((l) => !l.startsWith("ok")).join("\n"));
});

test("the tool", async () => {
	assert.match(await guest.run("snowglobe"), /^connected +1$/m);
	await guest.run("snowglobe set wind 40 time_of_day 17:30; snowglobe message Hoi zäme");
	assert.equal(await guest.run(`cat ${G}/wind ${G}/time_of_day ${G}/message`), "40\n1050\nHoi zäme");
	await browser.until(`document.querySelector(".background > [role=group]").getAttribute("aria-label").includes("Hoi zäme")`);
	assert.match(await guest.run("snowglobe set wind 400"), /'400' is not a value for wind/);
	await guest.run("snowglobe led red heartbeat");
	assert.match(await guest.run("cat /sys/class/leds/globe0:red:tree/trigger"), /\[heartbeat\]/);
	await guest.run("snowglobe led all 255; snowglobe shake 80");
	await guest.run("snowglobe reset");
});

test("the modes", async () => {
	await guest.run("snowglobe mode scene");
	await browser.until(`document.querySelector(".background > [role=group]").getAttribute("aria-label").includes("village")`);
	await browser.until("document.querySelectorAll('.background canvas').length === 4", 3000);
	await sleep(500);
	await shot("linux-scene");
	await guest.run("snowglobe reset");
	await browser.until("document.querySelectorAll('.background canvas').length === 2", 3000);
	assert.equal(await guest.run("snowglobe get mode"), "raw");
});

test("the switch in the page sets the mode in Linux", async () => {
	for (const mode of ["raw [scene]", "[raw] scene"]) {
		const box = await browser.eval("(({ x, y, width, height }) => ({ x, y, width, height }))(document.querySelector('.background [role=switch]').getBoundingClientRect())");
		await browser.mouse("mousePressed", box.x + box.width / 2, box.y + box.height / 2);
		await browser.mouse("mouseReleased", box.x + box.width / 2, box.y + box.height / 2);
		await until(`cat ${G}/mode`, mode);
		await sleep(1200);
	}
});

test("the button on the board shakes it, a click beside it does not", async () => {
	const count = async () => (await guest.run(`cat ${G}/clicks ${G}/shakes`)).split("\n").map(Number);
	const [clicks, shakes] = await count() as [number, number];
	const box = await scene("(({ x, y, width, height }) => ({ x, y, width, height }))(scene.getBoundingClientRect())");
	await browser.mouse("mousePressed", box.x + box.width / 2, box.y + box.height * 0.4);
	await browser.mouse("mouseReleased", box.x + box.width / 2, box.y + box.height * 0.4);
	await until(`cat ${G}/clicks ${G}/shakes`, `${clicks + 1}\n${shakes}`);
	// The pointer says where the button is
	let found = false;
	for (let y = box.y + box.height * 0.5; y < box.y + box.height && !found; y += 10)
		for (let x = box.x; x < box.x + box.width && !found; x += 10) {
			await browser.mouse("mouseMoved", x, y);
			if (!(found = (await scene("scene.style.cursor")) === "pointer")) continue;
			await browser.mouse("mousePressed", x, y);
			await browser.mouse("mouseReleased", x, y);
		}
	assert.ok(found);
	await until(`cat ${G}/clicks ${G}/shakes`, `${clicks + 2}\n${shakes + 1}`);
	await shot("linux-raw-shaken");
});

test("a click and a drag shake the village, and Linux hears of it", async () => {
	await guest.run("snowglobe mode scene");
	await browser.until("document.querySelectorAll('.background canvas').length === 4", 3000);
	const count = async () => (await guest.run(`cat ${G}/clicks ${G}/shakes`)).split("\n").map(Number);
	const [clicks, shakes] = await count() as [number, number];
	const box = await scene("(({ x, y, width, height }) => ({ x, y, width, height }))(scene.getBoundingClientRect())");
	const x = box.x + box.width / 2, y = box.y + box.height / 3;
	await browser.mouse("mousePressed", x, y);
	await browser.mouse("mouseReleased", x, y);
	await until(`cat ${G}/clicks ${G}/shakes`, `${clicks + 1}\n${shakes + 1}`);

	await sleep(400);
	await guest.run("snowglobe watch echo VISITOR > watch.log & watcher=$!");
	await sleep(700);
	await browser.mouse("mousePressed", x, y);
	for (let i = 0; i < 12; i++) {
		await browser.mouse("mouseMoved", x + (i % 2 ? -90 : 90), y);
		await sleep(40);
	}
	await browser.mouse("mouseReleased", x, y);
	await shot("linux-shaken");
	for (let i = 0; i < 40 && !(await guest.run("cat watch.log")).includes("VISITOR"); i++) await sleep(100);
	await guest.run("kill $watcher");
	assert.match(await guest.run("cat watch.log"), /shake number \d+\nVISITOR/);
	assert.ok((await count())[1]! > shakes + 1);
});

test("poll() waits for a shake", { skip: !process.env.WAIT_ATTR }, async () => {
	await guest.put("/tmp/wait-attr", readFileSync(process.env.WAIT_ATTR!));
	await sleep(400);
	const shakes = Number(await guest.run(`cat ${G}/shakes`));
	assert.equal(await guest.run(`./wait-attr ${G}/shakes 1000; echo $?`), "1", "no shake, no wakeup");
	await guest.run(`./wait-attr ${G}/shakes 10000 > poll.log &`);
	await guest.run(`./wait-attr ${G}/connected 10000 > poll2.log &`);
	await sleep(300);
	await browser.mouse("mousePressed", 1100, 300);
	await browser.mouse("mouseReleased", 1100, 300);
	await until("cat poll.log", String(shakes + 1));
	await guest.run("snowglobe off");
	await until("cat poll2.log", "0");
	await guest.run("snowglobe on");
});

test("the page side goes away and comes back", async () => {
	await until(`cat ${G}/connected`, "1");
	await guest.run(`echo 12:34 > /dev/null; snowglobe message Still here`);
	await browser.eval(`document.querySelector(".background").replaceChildren()`);
	await browser.until(`document.querySelector(".background > [role=group]")?.getAttribute("aria-label")?.includes("Still here")`, 10000);
	await until(`cat ${G}/connected`, "1");
});

test("off and on", async () => {
	await guest.run("snowglobe off");
	await browser.until(`!document.querySelector(".background > *")`, 5000);
	await guest.run("snowglobe on");
	await browser.until(`document.querySelectorAll(".background canvas").length === 4`, 5000);
});

test("a reboot of Linux brings one new globe", async () => {
	await guest.run(`snowglobe message Before`);
	await browser.eval("void (globalThis.old = ioDom.vm)");
	await guest.type("reboot\n");
	await browser.until("ioDom.vm && ioDom.vm !== old", 60000);
	await guest.boot();
	await until(`cat ${G}/connected ${G}/message`, "1\nMerry Christmas");
	assert.equal(await browser.eval(`document.querySelectorAll(".background > *").length`), 1);
});

test("a reload of the page too", async () => {
	await browser.open(`file://${html}`);
	await guest.boot();
	await until(`cat ${G}/connected`, "1");
	assert.equal(await browser.eval(`document.querySelectorAll(".background > *").length`), 1);
});

test("no errors in the page", () => assert.deepEqual(browser.console.filter((l) => /^(exception|error|warning)/.test(l)), []));
