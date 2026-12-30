// The plugin end to end: a real Pi Roam server with this plugin, real commands on this machine and a faux model. A
// session's agent starts watches with its tools; what they see reaches the session as the plugin's input, which starts
// its next run. Time is divided (`MONITOR_TEST_PACE`), so a check's 10 seconds are a fraction of one. One server a case.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, until, Workspace, withTicks } from "@earendil-works/pi-roam/v1";
import {
	owner as machineOwner,
	TEST_MODEL_PROVIDER,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import {
	asOwner,
	fakeGh,
	newSession,
	onWatch,
	piOf,
	placeOf,
	pluginAt,
	pluginCopy,
	pullRequestAnswer,
	saidOf,
	say,
	script,
	sessionsAnswer,
	TOOLS,
	type World,
	wakesOf,
	watchNamed,
} from "./world.ts";

let world: World;
let plugin: string;
/** A folder of the case's own, where its commands run. */
let folder: string;

beforeEach(async () => {
	process.env.MONITOR_TEST_PACE = "20";
	plugin = await pluginCopy();
	folder = await mkdtemp(join(tmpdir(), "monitor-case-"));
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

/** A script answer calling tool `verb` with `args` in the case's folder. */
const call = (verb: string, args: object) =>
	script(`return await ${TOOLS}${verb}(${JSON.stringify({ cwd: folder, ...args })});`);

/** A session whose agent starts the watch `args` of tool `verb` and then answers `Woken.` to whatever comes. */
async function watching(verb: string, args: object) {
	await sessionsAnswer(world, [call(verb, args), "Started.", ...Array.from({ length: 30 }, () => "Woken.")]);
	const session = await newSession(world, "Desk");
	await say(world, session, "Watch it");
	await saidOf(world, session, "Started.");
	return session;
}

/** Waits until `test` holds. */
async function eventually(test: () => boolean | Promise<boolean>): Promise<void> {
	while (!(await test())) await new Promise((resolve) => setTimeout(resolve, 20));
}

/** Whether process `pid` runs. */
function runs(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

const pidIn = async (file: string) => Number(await readFile(join(folder, file), "utf8"));

it("wakes the agent with a followed log's matching lines, and shows the whole log", async () => {
	await writeFile(join(folder, "app.log"), "old error\n");
	const session = await watching("follow", { name: "Log", command: "tail -n 0 -F app.log", match: "error" });
	const watch = await watchNamed(world, session, "Log");
	// `tail` says nothing as it starts: written until it hears one.
	await onWatch(world, session, watch, async (ref, ctx) => {
		const writing = setInterval(() => void appendFile(join(folder, "app.log"), "all fine\n"), 50);
		await until(ref.sees, ({ log }) => log.includes("all fine"), within("the log", ctx));
		clearInterval(writing);
	});
	await appendFile(join(folder, "app.log"), "an error: disk full\n");
	const [text] = await wakesOf(world, session, (texts) => texts.length === 1, "the wake");
	assert.match(text!, /Watch "Log" \([^)]+, follow\): new output\./);
	assert.match(text!, /<output>\nan error: disk full\n<\/output>/);
	assert.match(text!, /It keeps watching\./);
	await saidOf(world, session, "Woken.");
	await onWatch(world, session, watch, async (ref, ctx) => {
		const seen = await until(ref.watch, ({ wakes }) => wakes === 1, within("the wake counted", ctx));
		assert.equal(seen.standing, "running");
	});
});

it("tells a followed command's exit code with its last words, though they end in no newline", async () => {
	const session = await watching("follow", { name: "Job", command: "printf 'one\\ntwo'; exit 3" });
	const texts = await wakesOf(world, session, (all) => all.join().includes("exited"), "the exit");
	assert.match(texts.join("\n"), /one\ntwo/);
	assert.match(texts.at(-1)!, /its command exited with code 3\..*This watch has ended\./s);
	const watch = await watchNamed(world, session, "Job");
	await onWatch(world, session, watch, async (ref, ctx) => {
		const seen = await until(ref.watch, ({ standing }) => standing !== "running", within("its end", ctx));
		assert.deepEqual([seen.standing, seen.exitCode], ["exited", 3]);
		await until(ref.sees, ({ log }) => log === "one\ntwo", within("its log kept", ctx));
	});
});

it("ends at what it waits for, waking once, and kills the command", async () => {
	const command = "echo $$ > pid; echo step; echo ready; while true; do sleep 0.1; done";
	const session = await watching("follow", { name: "Ready", command, until: "^ready$" });
	const texts = await wakesOf(world, session, (all) => all.length > 0, "the end");
	assert.equal(texts.length, 1);
	assert.match(texts[0]!, /what you waited for is there\.\n\n<output>\nready\n<\/output>/);
	const pid = await pidIn("pid");
	await eventually(() => !runs(pid));
});

it("wakes only when a check's output changes, saying what changed", async () => {
	await writeFile(join(folder, "state"), "build: running\nowner: ann\n");
	const session = await watching("check", { name: "State", command: "echo x >> looks; cat state", every: 10 });
	const looks = async () => (await readFile(join(folder, "looks"), "utf8")).length / 2;
	const before = await looks();
	// Looked again, nothing changed: nobody woken.
	await eventually(async () => (await looks()) >= before + 3);
	assert.deepEqual(await wakesOf(world, session, () => true, "no wake"), []);
	await writeFile(join(folder, "state"), "build: passed\nowner: ann\n");
	const [text] = await wakesOf(world, session, (texts) => texts.length > 0, "the change");
	assert.match(text!, /<output>\n- build: running\n\+ build: passed\n<\/output>/);
});

it("wakes at a pull request's news and ends with its merge", async () => {
	const undo = await fakeGh(folder);
	try {
		const session = await watching("pr", { pr: "https://github.com/acme/app/pull/12", every: 10 });
		// The start's answer has the pull request as it is.
		await saidOf(world, session, "review decision: review required");
		const said = { author: { login: "ann" }, url: "https://gh/1", bodyText: "Looks good" };
		const reviews = { nodes: [{ ...said, state: "APPROVED" }] };
		await writeFile(join(folder, "pr.json"), pullRequestAnswer({ reviews, reviewDecision: "APPROVED" }));
		const [text] = await wakesOf(world, session, (texts) => texts.length > 0, "the review");
		assert.match(text!, /pull request acme\/app#12\): something changed\./);
		assert.match(
			text!,
			/<output>\nreview decision: approved\nreview \(approved\) by @ann https:\/\/gh\/1: Looks good\n<\/output>/,
		);
		await writeFile(join(folder, "pr.json"), pullRequestAnswer({ reviews, state: "MERGED" }));
		const texts = await wakesOf(world, session, (all) => all.length > 1, "the merge");
		assert.match(texts[1]!, /was merged or closed\..*state: merged.*This watch has ended/s);
	} finally {
		undo();
	}
});

it("starts nothing for a check that fails, and says once when a running one keeps failing", async () => {
	await sessionsAnswer(world, [
		script(
			`try { await ${TOOLS}check({ name: 'Bad', command: 'echo no >&2; exit 2' }); } ` +
				`catch (error) { return error.message + ' left: ' + (await ${TOOLS}list({})).watches.length; }`,
		),
		"Refused.",
	]);
	const refused = await newSession(world, "Refused");
	await say(world, refused, "Watch it");
	assert.match(await saidOf(world, refused, "Refused."), /first check failed \(exit code 2: no\).*left: 0/);
	await writeFile(join(folder, "state"), "up\n");
	const session = await watching("check", { name: "State", command: "cat state", every: 10 });
	await rm(join(folder, "state"));
	const [text] = await wakesOf(world, session, (texts) => texts.length > 0, "the failure told");
	assert.match(text!, /its check failed 5 times in a row \(exit code 1.*It keeps watching\./s);
});

it("goes on over a restart: a log's lines written meanwhile are told once, a check's change is seen", async () => {
	await writeFile(join(folder, "state"), "one\n");
	await writeFile(join(folder, "app.log"), "");
	await sessionsAnswer(world, [
		script(
			`await ${TOOLS}follow({ name: 'Log', cwd: ${JSON.stringify(folder)}, command: 'echo $$ > pid; tail -n +1 -F app.log' });\n` +
				`return await ${TOOLS}check({ name: 'State', cwd: ${JSON.stringify(folder)}, command: 'cat state' });`,
		),
		"Started.",
		...Array.from({ length: 10 }, () => "Woken."),
	]);
	const session = await newSession(world, "Desk");
	await say(world, session, "Watch both");
	await saidOf(world, session, "Started.");
	await appendFile(join(folder, "app.log"), "before\n");
	await wakesOf(world, session, (texts) => texts.join().includes("before"), "the first line");
	await saidOf(world, session, "Woken.");
	const pid = await pidIn("pid");
	const { t } = world;
	const next = t.restart(context);
	await appendFile(join(folder, "app.log"), "meanwhile\n");
	await writeFile(join(folder, "state"), "two\n");
	world = { ...world, t: await next };
	const texts = await wakesOf(
		world,
		session,
		(all) => all.join().includes("meanwhile") && all.join().includes("+ two"),
		"both after the restart",
	);
	assert.equal(texts.filter((text) => /^before$/m.test(text)).length, 1, "told once");
	assert.equal(texts.filter((text) => /^meanwhile$/m.test(text)).length, 1, "told once");
	assert.ok(runs(pid), "the same program");
	// Its thing deleted, its program goes.
	const log = await watchNamed(world, session, "Log");
	await asOwner(world, async (ctx) => {
		const place = withTicks(await ctx.get(Workspace, { workspace: placeOf(session) }), "move")!;
		await place.removeThing({ thing: log }, ctx);
	});
	await eventually(() => !runs(pid));
});

it("stops one that wakes too often, and one whose session is archived, killing their commands", async () => {
	const noisy = await watching("follow", {
		name: "Noise",
		command: "echo $$ > noisy; i=0; while true; do echo line $((i++)); sleep 0.02; done",
	});
	const texts = await wakesOf(world, noisy, (all) => all.join().includes("woke you more than"), "the stop");
	assert.match(texts.at(-1)!, /narrower `match`.*This watch has ended/s);
	const quiet = await watching("follow", { name: "Quiet", command: "echo $$ > quiet; sleep 600", match: "never" });
	const pids = [await pidIn("noisy"), await pidIn("quiet")];
	const things = await thingsStore(world.t.host, context);
	await things.setArchived({ parent: world.pi, workspace: placeOf(quiet), archived: true }, context);
	await eventually(() => !pids.some(runs));
});

it("tells the agent when a person stops one, and removes the one the agent stops", async () => {
	const session = await watching("follow", { name: "Long", command: "sleep 600" });
	const watch = await watchNamed(world, session, "Long");
	await onWatch(world, session, watch, (ref, ctx) => ref.stop({}, ctx));
	const [text] = await wakesOf(world, session, (texts) => texts.length > 0, "the stop told");
	assert.match(text!, /a person stopped it\.\nThis watch has ended\./);
	await sessionsAnswer(world, [
		script(
			`const { watch } = await ${TOOLS}follow({ name: 'Mine', command: 'sleep 600' });\n` +
				`const { standing } = await ${TOOLS}read({ watch });\nawait ${TOOLS}stop({ watch });\n` +
				`return standing + ', left: ' + (await ${TOOLS}list({})).watches.length;`,
		),
		"Done.",
	]);
	const other = await newSession(world, "Other");
	await say(world, other, "Try it");
	assert.match(await saidOf(world, other, "Done."), /running, left: 0/);
});

/** A log followed for good: it writes its process's id, and starts at the log's end. */
const FOR_GOOD = { name: "Log", command: "echo $$ > pid; exec tail -n 0 -F app.log", hours: 0, restart: true };

/** Writes `line` to the case's log again and again until the agent of `session` was told of it. */
async function toldOf(session: Awaited<ReturnType<typeof watching>>, line: string): Promise<readonly string[]> {
	const writing = setInterval(() => void appendFile(join(folder, "app.log"), `${line}\n`), 100);
	try {
		return await wakesOf(world, session, (texts) => texts.join().includes(line), line);
	} finally {
		clearInterval(writing);
	}
}

it("starts a killed command again where it may, and tells the agent", async () => {
	await writeFile(join(folder, "app.log"), "");
	const session = await watching("follow", FOR_GOOD);
	assert.match(await saidOf(world, session, "Started."), /"ends":null,"restart":true/);
	const first = await pidIn("pid");
	process.kill(first, "SIGKILL");
	const texts = await wakesOf(world, session, (all) => all.length > 0, "the restart told");
	assert.match(texts[0]!, /its command was lost .* was started again\..*It keeps watching\./s);
	const second = await pidIn("pid");
	assert.notEqual(second, first);
	assert.ok(runs(second));
	await toldOf(session, "after it");
});

it("starts a command again whose machine restarted while Pi was down", async () => {
	await writeFile(join(folder, "app.log"), "");
	const session = await watching("follow", FOR_GOOD);
	const first = await pidIn("pid");
	const holder = Number(execFileSync("ps", ["-o", "ppid=", "-p", `${first}`], { encoding: "utf8" }));
	const { t } = world;
	await t.stop(context);
	// What a restart of the machine leaves: neither the program nor what kept it.
	for (const pid of [holder, first]) if (runs(pid)) process.kill(pid, "SIGKILL");
	world = { ...world, t: await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER], dataDir: t.dataDir }, context) };
	const texts = await toldOf(session, "after it");
	assert.match(texts.join("\n"), /was started again/);
	assert.notEqual(await pidIn("pid"), first);
});

it("gives up on a command that keeps getting lost right after its start", async () => {
	process.env.MONITOR_TEST_PACE = "200";
	const session = await watching("follow", { name: "Dies", command: "echo x >> starts; kill -9 $$", restart: true });
	const texts = await wakesOf(world, session, (all) => all.join().includes("ended"), "the end");
	assert.match(texts.at(-1)!, /kept getting lost right after it was started again\./);
	assert.equal((await readFile(join(folder, "starts"), "utf8")).length / 2, 6);
});

it("says so when a command printed more than is kept while Pi was down", async () => {
	const command =
		"echo before; until [ -e go ]; do sleep 0.05; done; yes 0123456789012345678901234567890 | head -n 200000; " +
		"echo after; echo x > done; sleep 600";
	const session = await watching("follow", { name: "Much", command, match: "before|after" });
	await wakesOf(world, session, (all) => all.join().includes("before"), "the first line");
	const { t } = world;
	await t.stop(context);
	await writeFile(join(folder, "go"), "");
	await eventually(() => readFile(join(folder, "done")).then(Boolean, () => false));
	world = { ...world, t: await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER], dataDir: t.dataDir }, context) };
	const texts = await wakesOf(world, session, (all) => all.join().includes("after"), "what came meanwhile");
	assert.match(texts.join("\n"), /some output is missing/);
});

it("ends at its time limit and says so; one without a limit goes on", async () => {
	// An hour is under a second.
	process.env.MONITOR_TEST_PACE = "5000";
	await sessionsAnswer(world, [
		script(
			`await ${TOOLS}follow({ name: 'Good', command: 'sleep 600', hours: 0 });\n` +
				`return await ${TOOLS}follow({ name: 'Hour', command: 'sleep 600', hours: 1 });`,
		),
		"Started.",
		"Woken.",
	]);
	const session = await newSession(world, "Desk");
	await say(world, session, "Watch both");
	const [text] = await wakesOf(world, session, (texts) => texts.length > 0, "the limit");
	assert.match(text!, /Watch "Hour" .* its time limit is up\..*This watch has ended/s);
	await onWatch(world, session, await watchNamed(world, session, "Good"), async (ref, ctx) => {
		const { standing, endsAt } = await until(ref.watch, () => true, ctx);
		assert.deepEqual([standing, endsAt], ["running", 0]);
	});
});

for (const version of ["0.1.0", "0.2.0"])
	it(`goes on with the watches ${version} started, waking the main conversation`, async () => {
		const old = await pluginAt(`v${version}`);
		await world.t.close(context);
		const t = await testServer({ plugins: [old, TEST_MODEL_PROVIDER] }, context);
		world = { t, owner: await machineOwner(t, context), pi: await piOf(t) };
		await writeFile(join(folder, "app.log"), "");
		await writeFile(join(folder, "state"), "one\n");
		const cwd = JSON.stringify(folder);
		await sessionsAnswer(world, [
			script(
				`await ${TOOLS}check({ name: 'State', cwd: ${cwd}, command: 'cat state', every: 10 });\n` +
					`return await ${TOOLS}follow({ name: 'Log', cwd: ${cwd}, command: 'echo $$ > pid; exec tail -n 0 -F app.log' });`,
			),
			"Started.",
			"Woken.",
		]);
		const session = await newSession(world, "Desk");
		await say(world, session, "Watch both");
		// The old server's answer: this version's contract can't read it there.
		const ends = /"ends":"([^"]+)"/.exec(await saidOf(world, session, "Started."))![1]!;
		const pid = await pidIn("pid");
		const watch = await watchNamed(world, session, "Log");
		await t.stop(context);
		await writeFile(join(folder, "state"), "two\n");
		const next = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER], dataDir: t.dataDir }, context);
		world = { ...world, t: next };
		await wakesOf(world, session, (texts) => texts.join().includes("+ two"), "the check's change");
		await toldOf(session, "after the update");
		assert.ok(runs(pid), "the same program");
		await onWatch(world, session, watch, async (ref, ctx) => {
			const { standing, conversation, endsAt } = await until(ref.watch, () => true, ctx);
			assert.deepEqual([standing, conversation, endsAt], ["running", "", Date.parse(ends)]);
		});
		await rm(old, { recursive: true, force: true });
	});
