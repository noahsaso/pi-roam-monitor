// The box above the composer in the whole app, as a person sees it: a session's agent starts watches, the box lists the
// running ones, a line opens to the watch's command, status and log, which grows while it is open, Stop ends it, and
// the box goes with the last one. A full page, since the box stands in the coding app's session view. Needs Chrome or
// Chromium (`CHROMIUM_BIN`). With `MONITOR_SHOTS` naming a folder it leaves the README's screenshots there.

import assert from "node:assert/strict";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import {
	type Browser,
	owner as machineOwner,
	openPage,
	PHONE,
	TEST_MODEL_PROVIDER,
	type Viewport,
} from "@earendil-works/pi-roam/v1/testing";
import { fakeGh, newSession, piOf, pluginCopy, saidOf, say, script, sessionsAnswer, spawning, TOOLS } from "./world.ts";

const SHOTS = process.env.MONITOR_SHOTS;

const DESKTOP: Viewport = { width: 1200, height: 800, phone: false };

/** Builds a server and a page: about 10 s alone, far more under load. */
const BROWSER = { timeout: 120_000, skip: (process.env.CHROMIUM_BIN ?? "") === "" ? "no CHROMIUM_BIN" : false };

it("lists the running watches above the composer and opens one in place", BROWSER, async () => {
	const plugin = await pluginCopy();
	const folder = await mkdtemp("/tmp/app-");
	const undo = await fakeGh(folder);
	const log = join(folder, "server.log");
	await writeFile(log, "");
	const page = await openPage(
		{ plugins: [plugin, TEST_MODEL_PROVIDER], as: (server, ctx) => machineOwner(server, ctx), viewport: DESKTOP },
		context,
	);
	const b = page.browser;
	try {
		const world = { t: page.server, owner: page.as, pi: await piOf(page.server) };
		const at = `cwd: ${JSON.stringify(folder)}`;
		await sessionsAnswer(world, [
			script(
				`await ${TOOLS}pr({ pr: 'acme/app#412', ${at} });\n` +
					`return await ${TOOLS}follow({ name: 'Dev server errors', command: 'tail -n +1 -F server.log', ` +
					`match: 'ERROR', ${at} });`,
			),
			"I'm watching PR #412 and the dev server's log. I'll pick it up from here as soon as a review comes in, a " +
				"check fails or the server logs an error.",
			"The server can't reach Postgres: nothing listens on port 5432. The container had stopped, so I started it again. " +
				"The next request went through, and I keep watching.",
		]);
		const session = await newSession(world, "Ship #412");
		await say(world, session, "Watch PR #412 and the dev server's log, and fix what comes up");
		await saidOf(world, session, "watching PR #412");
		await appendFile(log, "12:04:10 GET /health 200\n12:04:31 GET /api/watches 200\n");

		await sharp(b, DESKTOP);
		await page.open(`/at/w/${session}?app=pi.coding.app`);
		await b.wait(`document.querySelectorAll('[data-monitor-line="running"]').length === 2`);
		const { above, names } = (await b.evaluate(`(() => {
			const box = document.querySelector("[data-monitor-box]").getBoundingClientRect();
			const field = document.querySelector("[data-composer-field]").getBoundingClientRect();
			return {
				above: box.bottom <= field.top && Math.abs(box.left - field.left) < 2 && Math.abs(box.right - field.right) < 2,
				names: [...document.querySelectorAll("[data-monitor-line]")].map((line) => line.textContent),
			};
		})()`)) as { above: boolean; names: string[] };
		assert.ok(above, "right above the composer, as wide as its field");
		assert.deepEqual(names, ["PR acme/app#412Pull request", "Dev server errorsFollowing"]);

		await b.click(`[data-monitor-line]:last-child > button`);
		const shows = (text: string) =>
			b.wait(`document.querySelector("[data-monitor-details]")?.textContent.includes(${JSON.stringify(text)})`);
		await shows("tail -n +1 -F server.log");
		await shows("GET /api/watches 200");
		// It grows while it is open; a line that wakes nobody too.
		await appendFile(log, "12:05:02 GET /api/watches/7 200\n");
		await shows("GET /api/watches/7 200");
		await b.settled("[data-monitor-log]");
		await shot(b, "1-open");
		// The line it waits for: the agent wakes and answers, the watch goes on.
		await appendFile(log, "12:06:47 ERROR connect ECONNREFUSED 127.0.0.1:5432\n");
		await shows("ECONNREFUSED");
		await saidOf(world, session, "The next request went through");
		await b.wait(`document.body.textContent.includes("The next request went through")`);
		await b.click(`[data-monitor-line]:last-child > button`);
		assert.equal(await b.text("[data-monitor-woke]"), "12:06:47 ERROR connect ECONNREFUSED 127.0.0.1:5432");
		// The answer is written in, letter by letter.
		await new Promise((resolve) => setTimeout(resolve, SHOTS === undefined ? 0 : 1_500));
		await shot(b, "2-wake");
		// On a phone the box starts folded: a thin chip with the first one's name and how many more run.
		await sharp(b, PHONE);
		await b.wait(`document.querySelector("[data-monitor-box]") === null`);
		await b.wait(`document.querySelector("[data-monitor-unfold]") !== null`);
		assert.equal(
			await b.evaluate(`document.querySelector("[data-monitor-unfold]").textContent`),
			"WatchingPR acme/app#412+1 more",
		);
		await b.settled("[data-composer-field]");
		await shot(b, "3-phone-folded");
		assert.ok((await b.box("[data-monitor-unfold]")).height <= 32, "as thin as the subagents' chip");
		await b.click("[data-monitor-unfold]");
		await b.wait(`document.querySelectorAll('[data-monitor-line="running"]').length === 2`);
		assert.equal(await b.evaluate(`document.querySelector("[data-monitor-unfold]")`), null);
		await shot(b, "3-phone-lines");
		const { height } = await b.box("[data-monitor-box]");
		assert.ok(height <= 130, `two lines and the head are ${height} px high`);
		await b.click(`[data-monitor-line]:last-child > button`);
		await shows("ECONNREFUSED");
		await b.settled("[data-monitor-log]");
		await shot(b, "3-phone-open");
		await sharp(b, DESKTOP);
		await b.click(`[data-monitor-line]:last-child > button`);

		// Folded on a desktop too, which a page opened anew remembers.
		await b.click("[data-monitor-fold]");
		await b.wait(`document.querySelector("[data-monitor-box]") === null`);
		await b.reload();
		await b.wait(`document.querySelector("[data-monitor-unfold]") !== null`);
		assert.equal(await b.evaluate(`document.querySelector("[data-monitor-box]")`), null);
		await b.click("[data-monitor-unfold]");
		await b.wait(`document.querySelectorAll('[data-monitor-line="running"]').length === 2`);
		await b.click(`[data-monitor-line]:last-child > button`);

		// Stopped, the open one stays to be read until it is closed; then only the other is there.
		await b.click("[data-monitor-stop]");
		await b.wait(`document.querySelector('[data-monitor-line="stopped"]') !== null`);
		await shows("Stopped");
		await b.click(`[data-monitor-line="stopped"] > button`);
		await b.wait(`document.querySelectorAll("[data-monitor-line]").length === 1`);
		await b.click(`[data-monitor-line] > button`);
		await shows("acme/app#412");
		await b.click("[data-monitor-stop]");
		await b.wait(`document.querySelector('[data-monitor-line="stopped"]') !== null`);
		await b.click(`[data-monitor-line] > button`);
		await b.wait(`document.querySelector("[data-monitor-box]") === null`);
		await b.wait(`document.querySelector("[data-composer-field]") !== null`);
	} finally {
		undo();
		await page.close(context);
		await rm(plugin, { recursive: true, force: true });
		await rm(folder, { recursive: true, force: true });
	}
});

it("names the subagent a watch wakes over the main conversation, and shows a subagent its own", BROWSER, async () => {
	const plugin = await pluginCopy();
	const folder = await mkdtemp("/tmp/app-");
	const undo = await fakeGh(folder);
	const page = await openPage(
		{ plugins: [plugin, TEST_MODEL_PROVIDER], as: (server, ctx) => machineOwner(server, ctx), viewport: DESKTOP },
		context,
	);
	const b = page.browser;
	try {
		const world = { t: page.server, owner: page.as, pi: await piOf(page.server) };
		const at = `cwd: ${JSON.stringify(folder)}`;
		const reviewer = await spawning(world, "reviewer", [
			script(`return await ${TOOLS}pr({ pr: 'acme/app#412', ${at} });`),
			"The pull request is open. I wait for its review and pick it up from there.",
		]);
		await sessionsAnswer(world, [
			script(
				`return await ${TOOLS}follow({ name: 'Dev server errors', command: 'sleep 600', match: 'ERROR', ${at} });`,
			),
			reviewer,
			"The reviewer has #412 and waits for its review by itself. I keep an eye on the dev server.",
			"The reviewer opened #412 and will go on when the review is in. Nothing for you to do until then.",
		]);
		const session = await newSession(world, "Ship #412");
		await say(world, session, "Have #412 reviewed and see it through, and watch the dev server meanwhile");
		await saidOf(world, session, "Nothing for you to do until then");
		await sharp(b, DESKTOP);
		await page.open(`/at/w/${session}?app=pi.coding.app`);
		await b.wait(`document.querySelectorAll('[data-monitor-line="running"]').length === 2`);
		await b.wait(`document.querySelector("[data-monitor-whose]")?.textContent === "reviewer"`);
		const names = `[...document.querySelectorAll("[data-monitor-line]")].filter((line) => line.checkVisibility()).map((line) => line.querySelector("button").textContent)`;
		assert.deepEqual(await b.evaluate(names), ["Dev server errorsFollowing", "PR acme/app#412reviewerPull request"]);
		await b.wait(`document.body.textContent.includes("Nothing for you to do until then")`);
		// Its name in the details opens it beside the conversation: there its own watch alone, no name needed.
		await b.click(`[data-monitor-line]:last-child > button`);
		await b.click("[data-monitor-subagent]");
		await b.wait(`document.querySelectorAll("[data-monitor-box]").length === 2`);
		const [, own] = (await b.evaluate(
			`[...document.querySelectorAll("[data-monitor-box]")].map((box) => box.textContent)`,
		)) as string[];
		assert.equal(own, "Monitors1 activePR acme/app#412Pull request");
		await b.settled("[data-monitor-log]");
		await shot(b, "5-subagent");
		// Folded, it is drawn as the subagents' chip above it.
		await b.click("[data-monitor-fold]");
		await b.wait(`document.querySelectorAll("[data-monitor-unfold]").length === 2`);
		const looks = (await b.evaluate(`["[data-subagents-summary]", "[data-monitor-unfold]"].map((chip) => {
			const { height, left } = document.querySelector(chip).getBoundingClientRect();
			const { borderRadius, fontSize, backgroundColor } = getComputedStyle(document.querySelector(chip));
			return JSON.stringify({ height, left, borderRadius, fontSize, backgroundColor });
		})`)) as string[];
		assert.equal(looks[1], looks[0]);
		await sharp(b, PHONE);
		await b.wait(`document.querySelector("[data-monitor-unfold]") !== null`);
		if (SHOTS !== undefined) await b.screenshot("/tmp/chips-phone.png");
	} finally {
		undo();
		await page.close(context);
		await rm(plugin, { recursive: true, force: true });
		await rm(folder, { recursive: true, force: true });
	}
});

/** Sizes the page as `viewport` at twice its pixels, so the images stay sharp on a high-density screen. */
async function sharp(b: Browser, viewport: Viewport): Promise<void> {
	await b.size(viewport);
	await b.call("Emulation.setDeviceMetricsOverride", {
		width: viewport.width,
		height: viewport.height,
		deviceScaleFactor: 2,
		mobile: viewport.phone,
	});
}

/** Saves the page as `<name>.png` in `MONITOR_SHOTS`, if that is set. */
async function shot(b: Browser, name: string): Promise<void> {
	if (SHOTS === undefined) return;
	const { data } = (await b.call("Page.captureScreenshot", { format: "png" })) as { readonly data: string };
	await writeFile(join(SHOTS, `${name}.png`), Buffer.from(data, "base64"));
}
