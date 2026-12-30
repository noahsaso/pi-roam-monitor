// Watches of subagents, end to end on a real Pi Roam server: the subagent that starts one is woken by it, also idle and
// after a restart, and the main conversation is not; each sees its own, the main agent all; a subagent archived ends its
// watches, which the main agent is told once. Each subagent answers a script of its own (`spawning`). Time is divided as
// in `e2e.test.ts`.

import assert from "node:assert/strict";
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { owner as machineOwner, TEST_MODEL_PROVIDER, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import {
	archiveThread,
	newSession,
	onWatch,
	piOf,
	pluginCopy,
	saidOf,
	say,
	script,
	sessionsAnswer,
	spawning,
	TOOLS,
	threadNamed,
	type World,
	wakesOf,
	watchNamed,
} from "./world.ts";

let world: World;
let plugin: string;
let folder: string;

beforeEach(async () => {
	process.env.MONITOR_TEST_PACE = "20";
	plugin = await pluginCopy();
	folder = await mkdtemp(join(tmpdir(), "monitor-case-"));
	await writeFile(join(folder, "app.log"), "");
	const t = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	world = { t, owner: await machineOwner(t, context), pi: await piOf(t) };
});

afterEach(async () => {
	const errors = world.t.errors;
	await world.t.close(context);
	await rm(plugin, { recursive: true, force: true });
	await rm(folder, { recursive: true, force: true });
	assert.deepEqual(errors, []);
});

/** A script answer starting the case's log watch, named `name`. */
const follow = (name: string) =>
	script(
		`return await ${TOOLS}follow(${JSON.stringify({ name, cwd: folder, command: "echo $$ > pid; exec tail -n 0 -F app.log" })});`,
	);

/** A session whose subagent "reviewer" starts the watch "Log", ends its turn, and answers `then` from there on. */
async function waiting(then: readonly string[]) {
	const reviewer = await spawning(world, "reviewer", [follow("Log"), "Waiting for it.", ...then]);
	await sessionsAnswer(world, [reviewer, "The reviewer is on it.", ...Array.from({ length: 9 }, () => "Noted.")]);
	const session = await newSession(world, "Desk");
	await say(world, session, "Have it reviewed");
	const thread = await threadNamed(world, session, "reviewer");
	// Its first answer is reported as any subagent's: from here on it is idle.
	await saidOf(world, session, "Waiting for it.");
	return { session, thread };
}

const MAIN_WAKES = "what the main conversation was told";

it("wakes the subagent that started it, not the main conversation, and says how to tell the main agent", async () => {
	const tell = script(`return await tools.pi__subagents__tools__send({ to: "main", message: "Review is in." });`);
	const { session, thread } = await waiting([tell, "Told the main agent."]);
	await appendFile(join(folder, "app.log"), "review arrived\n");
	const [text] = await wakesOf(world, session, (all) => all.length > 0, "the subagent's wake", thread);
	assert.match(text!, /Watch "Log" .*new output\.\n\n<output>\nreview arrived\n<\/output>/s);
	assert.match(text!, /your answer now is not reported to the main agent.*pi__subagents__tools__send/s);
	// The main agent hears what the subagent sends it, and nothing from the watch.
	await saidOf(world, session, "Review is in.");
	await saidOf(world, session, "Told the main agent.", thread);
	assert.deepEqual(await wakesOf(world, session, () => true, MAIN_WAKES), []);
});

it("goes on over a restart of Pi, waking the idle subagent", async () => {
	const { session, thread } = await waiting(["Woken."]);
	const next = world.t.restart(context);
	await appendFile(join(folder, "app.log"), "meanwhile\n");
	world = { ...world, t: await next };
	const texts = await wakesOf(world, session, (all) => all.join().includes("meanwhile"), "the wake", thread);
	assert.equal(texts.length, 1);
	await saidOf(world, session, "Woken.", thread);
	assert.deepEqual(await wakesOf(world, session, () => true, MAIN_WAKES), []);
});

it("ends with its subagent: archived, that one stays so, and the main agent is told once", async () => {
	const { session, thread } = await waiting(["Woken."]);
	const watch = await watchNamed(world, session, "Log");
	await archiveThread(world, session, thread);
	// Something to tell as it goes: the one message says both.
	await appendFile(join(folder, "app.log"), "too late\n");
	const texts = await wakesOf(world, session, (all) => all.length > 0, MAIN_WAKES);
	assert.match(texts[0]!, /of your subagent "reviewer": that subagent was archived.*This watch has ended\./s);
	await onWatch(world, session, watch, async (ref, ctx) => {
		await until(ref.watch, ({ standing }) => standing === "unowned", within("its end", ctx));
	});
	const pid = Number(await readFile(join(folder, "pid"), "utf8"));
	for (;;) {
		try {
			process.kill(pid, 0);
		} catch {
			break;
		}
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	assert.equal((await wakesOf(world, session, () => true, MAIN_WAKES)).length, 1);
	assert.deepEqual(await wakesOf(world, session, () => true, "the archived subagent", thread), []);
});

it("shows a subagent its own, the main agent all, and tells the subagent when the main agent stops one", async () => {
	const names = `(await ${TOOLS}list({})).watches.map((one) => one.name + ":" + one.subagent).join()`;
	const mine = script(`await ${TOOLS}follow({ name: 'Theirs', command: 'sleep 600' });\nreturn 'sees ' + ${names};`);
	const reviewer = await spawning(world, "reviewer", [mine, "Waiting for it.", "Then I go on."]);
	const all = script(
		// Ten of its own: the subagent's one doesn't count among them, an eleventh is refused.
		`for (let at = 0; at < 9; at++) await ${TOOLS}follow({ name: 'More ' + at, command: 'sleep 600' });\n` +
			`const more = await ${TOOLS}follow({ name: 'Eleven', command: 'sleep 600' }).catch((error) => error.message);\n` +
			`const { watches } = await ${TOOLS}list({});\nconst theirs = watches.find((one) => one.name === 'Theirs');\n` +
			`await ${TOOLS}stop({ watch: theirs.watch });\n` +
			"return [more, watches.length, theirs.subagent, watches.find((one) => one.name === 'Mine').subagent].join('|');",
	);
	await sessionsAnswer(world, [
		script(`return await ${TOOLS}follow({ name: 'Mine', command: 'sleep 600' });`),
		reviewer,
		"The reviewer is on it.",
		all,
		"Stopped it.",
	]);
	const session = await newSession(world, "Desk");
	await say(world, session, "Have it reviewed");
	const thread = await threadNamed(world, session, "reviewer");
	await saidOf(world, session, "sees Theirs:reviewer", thread);
	assert.match(await saidOf(world, session, "Stopped it."), /runs 10 watches already[^|]*\|11\|reviewer\|/);
	const [text] = await wakesOf(world, session, (texts) => texts.length > 0, "the stop told", thread);
	assert.match(text!, /Watch "Theirs" [^:]*: the main agent stopped it\.\nThis watch has ended\./);
	assert.deepEqual(await wakesOf(world, session, () => true, MAIN_WAKES), []);
});
