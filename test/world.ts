// What the plugin's end-to-end tests share: a copy of the plugin a test server loads, sessions whose agents answer a
// script on a faux model, and a session's transcript and watches read as the owner.

import { execFileSync } from "node:child_process";
import { chmod, cp, mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	idOf,
	type PiRoamPrincipal,
	type SessionId,
	sessionOf,
	ThingsList,
	until,
	uuidv7,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import { makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	AgentConversation,
	AgentKind,
	SessionDefaultsKind,
	SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	ids,
	type PagePerson,
	type TestServer,
	testModelProvider,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import type { ConversationView, EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { type WatchId, WatchKind } from "../contract.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** The tools' names in a script, up to their verb. */
export const TOOLS = "tools.noahsaso__monitor__tools__";

/**
 * The plugin's own files in a folder of their own: the repository can't be a test server's plugin, as Pi Roam's
 * built-in plugins under its `node_modules` would lie inside it.
 */
export async function pluginCopy(): Promise<string> {
	const copy = await mkdtemp(join(tmpdir(), "monitor-plugin-"));
	for (const name of await readdir(ROOT))
		if (/\.(ts|tsx|css|json|md)$/.test(name) && name !== "package-lock.json")
			await cp(join(ROOT, name), join(copy, name));
	return copy;
}

/** Version `tag` of the plugin, as this repository's history has it, in a folder of its own. */
export async function pluginAt(tag: string): Promise<string> {
	const copy = await mkdtemp(join(tmpdir(), "monitor-old-"));
	const list = execFileSync("git", ["ls-tree", "--name-only", tag], { cwd: ROOT, encoding: "utf8" });
	for (const name of list.split("\n"))
		if (/\.(ts|tsx|css|json|md)$/.test(name) && name !== "package-lock.json")
			await writeFile(join(copy, name), execFileSync("git", ["show", `${tag}:${name}`], { cwd: ROOT }));
	return copy;
}

/** A code mode answer running `code`. */
export function script(code: string): string {
	return callAnswer("codemode", { code });
}

/** A test's server, its owner and its Pi. */
export type World = { readonly t: TestServer; readonly owner: PagePerson; readonly pi: WorkspaceId };

/** The Pi's root place. */
export function piOf(t: TestServer): Promise<WorkspaceId> {
	return t.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
}

/** Runs `fn` as the owner, over a link signed in as them. */
export async function asOwner<T>({ t, owner }: World, fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	return (await t.client(owner, context)).root(fn, context);
}

/** New sessions in Pi start on a faux model answering `answers`. */
export async function sessionsAnswer(world: World, answers: readonly string[]): Promise<void> {
	const { t, owner, pi } = world;
	const provider = await testModelProvider(t, { workspace: pi, by: owner, script: answers }, context);
	const defaults = await until(
		(await t.host.get(OneThing, { kind: SessionDefaultsKind.name }, context)).thing,
		(id) => id !== "",
		within("Pi's session defaults", context),
	);
	await asOwner(world, async (ctx) => {
		const at = { workspace: pi, thing: ids.thing(defaults, SessionDefaultsKind) };
		const ref = await ctx.get(SessionDefaultsKind.contract, at);
		await withTicks(ref, "edit")!.setFields(
			{ model: { provider, model: ids.model("faux-1"), thinking: "off" } },
			ctx,
		);
	});
}

/** A code mode answer starting subagent `name` on a faux model of its own that answers `answers`. */
export async function spawning(world: World, name: string, answers: readonly string[], more = ""): Promise<string> {
	const { t, owner, pi } = world;
	const made = { workspace: pi, by: owner, script: answers, name: `Faux ${name}` };
	const model = { provider: await testModelProvider(t, made, context), model: "faux-1", thinking: "off" };
	const args = JSON.stringify({ name, task: "Wait for it", model, tools: ["noahsaso__monitor__tools"] });
	return script(`const thread = await tools.pi__subagents__tools__spawn(${args});\n${more}\nreturn thread;`);
}

/** A new session in Pi, made by the owner. */
export function newSession({ t, owner, pi }: World, name: string): Promise<SessionId> {
	return t.host.root(async (ctx) => {
		const { workspace } = await makeWorkspace(
			await ctx.get(Things, {}),
			SessionWorkspace,
			{ workspace: pi, name, input: {}, by: { kind: "person", person: owner.person } },
			ctx,
		);
		return sessionOf(workspace);
	}, context);
}

/** Session `session` as the workspace it is, by the same id. */
export function placeOf(session: SessionId): WorkspaceId {
	return session as unknown as WorkspaceId;
}

/** Session `session`'s agent thing. */
async function agentOf(session: SessionId, ctx: Ctx<PiRoamPrincipal>) {
	const things = await ctx.get(ThingsList, { workspace: placeOf(session), kind: AgentKind.name, from: "" });
	const [row] = (await until(things.list, (list) => list.rows.length > 0, within("the agent's row", ctx))).rows;
	return ctx.get(AgentKind.contract, { workspace: placeOf(session), thing: idOf(AgentKind, row!)! });
}

/** The conversation of session `session`'s subagent named `name`, archived or not. */
export function threadNamed(world: World, session: SessionId, name: string): Promise<ConversationKey> {
	return asOwner(world, async (ctx) => {
		const agent = withTicks(await agentOf(session, ctx), "read")!;
		const { rows } = await until(
			agent.subagents,
			(list) => list.rows.some((row) => row.name === name),
			within(`subagent ${name}`, ctx),
		);
		return rows.find((row) => row.name === name)!.conversation;
	});
}

/** Archives subagent `conversation` of `session` as the owner. */
export function archiveThread(world: World, session: SessionId, conversation: ConversationKey): Promise<void> {
	return asOwner(world, async (ctx) => {
		await withTicks(await agentOf(session, ctx), "archive")!.archiveAgent({ conversation, archived: true }, ctx);
	});
}

/** Conversation `conversation` of session `session`; left out: its main one. */
async function feedOf(session: SessionId, conversation: ConversationKey | undefined, ctx: Ctx<PiRoamPrincipal>) {
	if (conversation !== undefined) return ctx.get(AgentConversation, { session, conversation });
	const agent = await agentOf(session, ctx);
	const main = (await until(agent.main, (key) => key !== null, within("the agent's main", ctx)))!;
	return ctx.get(AgentConversation, { session, conversation: main });
}

/** Sends `text` to session `session`'s agent as the owner. */
export function say(world: World, session: SessionId, text: string): Promise<void> {
	return asOwner(world, async (ctx) => {
		const feed = await feedOf(session, undefined, ctx);
		await withTicks(feed, "send")!.submit({ parts: [text], whenBusy: "followUp", requestId: uuidv7() }, ctx);
	});
}

/** The entries of session `session`'s main conversation (or `conversation`) once `test` holds of them. */
export function entriesOf(
	world: World,
	session: SessionId,
	test: (entries: readonly EntryRecord[]) => boolean,
	what: string,
	conversation?: ConversationKey,
): Promise<readonly EntryRecord[]> {
	return asOwner(world, async (ctx) => {
		const view = (await until(
			withTicks(await feedOf(session, conversation, ctx), "read")!.view,
			(value) => test((value as ConversationView | null)?.entries ?? []),
			within(what, ctx),
		)) as ConversationView | null;
		return view?.entries ?? [];
	});
}

/** What the plugin told session `session`'s agent, each as text, once `test` holds of it. */
export async function wakesOf(
	world: World,
	session: SessionId,
	test: (texts: readonly string[]) => boolean,
	what: string,
	conversation?: ConversationKey,
): Promise<readonly string[]> {
	const texts = (entries: readonly EntryRecord[]) =>
		entries
			.filter((entry) => {
				const author = inputAuthor(entry);
				return author?.kind === "plugin" && author.plugin === "noahsaso.monitor";
			})
			.map((entry) => JSON.stringify(entry.model).replaceAll("\\n", "\n").replaceAll('\\"', '"'));
	return texts(await entriesOf(world, session, (entries) => test(texts(entries)), what, conversation));
}

/** Session `session`'s conversation as one text, once it says `words`. */
export async function saidOf(
	world: World,
	session: SessionId,
	words: string,
	conversation?: ConversationKey,
): Promise<string> {
	const text = (entries: readonly EntryRecord[]) => JSON.stringify(entries).replaceAll("\\", "");
	return text(await entriesOf(world, session, (entries) => text(entries).includes(words), words, conversation));
}

/** The watch named `name` in `session`, once it is there. */
export function watchNamed(world: World, session: SessionId, name: string): Promise<WatchId> {
	return asOwner(world, async (ctx) => {
		const { list } = await ctx.get(ThingsList, { workspace: placeOf(session), kind: WatchKind.name, from: "here" });
		const { rows } = await until(list, ({ rows }) => rows.some((row) => row.name === name), within(name, ctx));
		return idOf(WatchKind, rows.find((row) => row.name === name)!)!;
	});
}

/** Runs `fn` on watch `watch` of `session` as the owner. */
export function onWatch<T>(
	world: World,
	session: SessionId,
	watch: WatchId,
	fn: (ref: Awaited<ReturnType<typeof opened>>, ctx: Ctx<PiRoamPrincipal>) => Promise<T>,
): Promise<T> {
	return asOwner(world, async (ctx) => fn(await opened(session, watch, ctx), ctx));
}

async function opened(session: SessionId, watch: WatchId, ctx: Ctx<PiRoamPrincipal>) {
	return withTicks(await ctx.get(WatchKind.contract, { workspace: placeOf(session), thing: watch }), "edit")!;
}

/** A pull request as GitHub answers the plugin's query, with `change`. */
export function pullRequestAnswer(change: object = {}): string {
	const pullRequest = {
		title: "Keep watches over a restart",
		state: "OPEN",
		isDraft: false,
		headRefOid: "3f1c9ab27d",
		mergeable: "MERGEABLE",
		reviewDecision: "REVIEW_REQUIRED",
		comments: { nodes: [] },
		reviews: { nodes: [] },
		reviewThreads: { nodes: [] },
		commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
		...change,
	};
	return JSON.stringify({ data: { repository: { pullRequest } } });
}

/** Puts a stand-in for `gh` first on this process's `PATH`: it prints `folder`'s `pr.json`. Answers what undoes it. */
export async function fakeGh(folder: string): Promise<() => void> {
	const bin = join(folder, "bin");
	await mkdir(bin);
	await writeFile(join(folder, "pr.json"), pullRequestAnswer());
	await writeFile(join(bin, "gh"), `#!/bin/sh\nexec cat "${join(folder, "pr.json")}"\n`);
	await chmod(join(bin, "gh"), 0o755);
	const before = process.env.PATH;
	process.env.PATH = `${bin}:${before}`;
	return () => {
		process.env.PATH = before;
	};
}
