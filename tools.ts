// The agents' monitor tools (`noahsaso__monitor__tools__<verb>`), behind code mode in the tools kind's namespace, for the
// main agent and its subagents alike: a watch wakes the conversation that started it. Each call holds the server's
// `MonitorAgents` for its call scope, saying which conversation calls.

import {
	agentTool,
	arr,
	bool,
	type Context,
	described,
	int,
	invalid,
	nul,
	obj,
	opt,
	resolvedPath,
	str,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey, Location, LocationInput } from "@earendil-works/pi-roam/v1/harness";
import { type ConversationId, chord } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import { MonitorToolsKind, WatchId } from "./contract.ts";
import { COMMAND_MAX, EVERY_MAX, EVERY_MIN, HOURS_MAX, NAME_MAX, NO_LIMIT, PATTERN_MAX } from "./limits.ts";
import { AgentOutput, AgentWatch, MonitorAgents, type ServedWatch } from "./own.ts";

/** The namespace's one line in every request's `codemode` section. */
export const MONITOR_DESCRIPTION =
	"Monitors: get woken the moment something happens (a pull request changes, a log line or job appears, a command's " +
	"output changes) instead of scheduling repeated checks or sleeping.";

/** What every monitor tool needs, on demand (`api("noahsaso__monitor__tools")`). Under code mode's 400 characters. */
export const MONITOR_INSTRUCTIONS =
	"A watch runs in the background, also while you are idle, and sends a message to whoever started it, main agent or " +
	"subagent: start it, then go on or end your turn; never poll or sleep for it. A subagent needing to wait starts its " +
	"own. People see the running ones above the composer. Stop a watch you no longer need.";

/** What the tools read of the session on its worker. */
export type Conversations = {
	/** Where a conversation works now; none when it works nowhere. */
	readonly location: (conversation: ConversationId, context: Context) => Promise<Location | undefined>;
	/** The subagent `conversation` is; none for the main one. */
	readonly subagent: (conversation: ConversationId, context: Context) => Promise<ConversationKey | undefined>;
	/** The name of subagent `conversation`, a key as the server answers it. */
	readonly nameOf: (conversation: string) => string | undefined;
};

const Name = described(str({ min: 1, max: NAME_MAX }), 'A short name people see ("CI on #412").');

const Cwd = described(
	str({ min: 1, max: 4096 }),
	"The folder it runs in: relative to your working directory, or full; never from `~`.",
);

const Match = described(
	str({ min: 1, max: PATTERN_MAX }),
	"A JavaScript regular expression ((?i) first ignores case): only lines matching it wake you.",
);

const Until = described(
	str({ min: 1, max: PATTERN_MAX }),
	"A regular expression: the first new line matching it wakes you and ends the watch. Given without `match`, nothing " +
		"else wakes you but the end.",
);

const Every = described(int({ min: EVERY_MIN, max: EVERY_MAX }), "Seconds between checks (30 if left out).");

const hours = (usual: string) =>
	described(
		int({ min: NO_LIMIT, max: HOURS_MAX }),
		`Hours until it ends by itself and tells you (${usual} if left out; 0: no time limit, for what is to run for good).`,
	);

const Restart = described(
	bool(),
	"Start the command again when it is lost without exiting by itself (its machine restarted, something killed it), and " +
		"tell you. Only for a command that is safe to run twice, as `tail -F`; for a watch that is to last. false if left out.",
);

const One = obj({ watch: described(WatchId, "The watch's id, from a start's or list's answer.") });

/** A tool's installed name: its verb under the tools kind. */
function toolName(verb: string): string {
	return agentTool(MonitorToolsKind.name, verb);
}

/** The monitor tools, by verb. */
export function monitorTools(conversations: Conversations) {
	return [
		followTool(conversations),
		checkTool(conversations),
		prTool(conversations),
		listTool(conversations),
		readTool(conversations),
		stopTool(conversations),
	];
}

function followTool(conversations: Conversations) {
	return defineTool({
		name: toolName("follow"),
		description:
			"Runs a shell command in the background and wakes you with its new output lines (gathered, at most one message " +
			"every 5 s) and when it exits, with its exit code. For logs (`tail -n 0 -F app.log`), streams and long jobs. " +
			"Give `match` unless every line matters: a watch that wakes you more than 20 times in 10 minutes is stopped. " +
			"In a pipe, make filters write at once (`grep --line-buffered`), or use `match`. It outlives restarts of Pi. At " +
			"most 10 watches run per conversation. Answers the watch.",
		parameters: obj({
			name: Name,
			command: described(str({ min: 1, max: COMMAND_MAX }), "The command, run with bash."),
			cwd: opt(Cwd),
			match: opt(Match),
			until: opt(Until),
			hours: opt(hours("24")),
			restart: opt(Restart),
		}),
		structuredOutputSchema: AgentOutput,
		execute: async ({ cwd, ...asked }, api, context) =>
			answered(await start(conversations, { kind: "follow", ...asked }, cwd, api, context)),
	});
}

function checkTool(conversations: Conversations) {
	return defineTool({
		name: toolName("check"),
		description:
			"Runs a shell command every few seconds without waking you, compares its output with the last run's, and wakes " +
			"you with the lines that changed. For state you can only ask for (`gh run view 123 --json status,conclusion`, " +
			"`curl -s …/health`, `git ls-remote origin main`). It must only read, exit 0 while all is well, take under 60 s " +
			"and print nothing that changes by itself (a time, a counter). It runs once at the start, whose output is in the " +
			"answer; a failing first run starts nothing. For a GitHub pull request use pr. Answers the watch and its output.",
		parameters: obj({
			name: Name,
			command: described(str({ min: 1, max: COMMAND_MAX }), "The command, run in a shell."),
			every: opt(Every),
			cwd: opt(Cwd),
			match: opt(Match),
			until: opt(Until),
			hours: opt(hours("24")),
		}),
		structuredOutputSchema: AgentOutput,
		execute: async ({ cwd, ...asked }, api, context) =>
			answered(await start(conversations, { kind: "check", ...asked }, cwd, api, context)),
	});
}

function prTool(conversations: Conversations) {
	return defineTool({
		name: toolName("pr"),
		description:
			"Watches a GitHub pull request and wakes you within seconds of a change: a new comment, review or commit, a " +
			"failed check, all checks ended, a merge conflict, a review decision; it ends when the pull request is merged or " +
			"closed. Your own pushes and comments count too. Reads with the machine's signed-in `gh`. `match` narrows it " +
			'("check|review"). Answers the watch and the pull request as it is now.',
		parameters: obj({
			pr: described(
				str({ min: 1, max: 500 }),
				"owner/repo#number or its address; from a checkout also its number or branch.",
			),
			name: opt(Name),
			every: opt(Every),
			cwd: opt(Cwd),
			match: opt(Match),
			until: opt(Until),
			hours: opt(hours("168")),
		}),
		structuredOutputSchema: AgentOutput,
		execute: async ({ pr, name, cwd, ...asked }, api, context) =>
			answered(
				await start(
					conversations,
					{ kind: "pr", name: name ?? `PR ${pr}`.slice(0, NAME_MAX), command: pr, ...asked },
					cwd,
					api,
					context,
				),
			),
	});
}

function listTool(conversations: Conversations) {
	return defineTool({
		name: toolName("list"),
		description:
			"Lists the watches, the oldest first: the running ones and the last that ended. A subagent sees its own; the main " +
			"agent every one of the session, each with the `subagent` it wakes.",
		parameters: obj({}),
		structuredOutputSchema: obj({ watches: arr(AgentWatch) }),
		replay: "safe",
		execute: async (_args, api, context) => {
			const caller = await callerOf(conversations, api, context);
			const { watches } = await chord(async (ctx) => (await ctx.get(MonitorAgents, {})).list(caller, ctx), context);
			return answered({ watches: watches.map((watch) => named(conversations, watch)) });
		},
	});
}

function readTool(conversations: Conversations) {
	return defineTool({
		name: toolName("read"),
		description:
			"Reads a watch and its log: a followed command's newest lines (matching or not; the last 200, at most 16K " +
			"characters), a check's or pull request's last output.",
		parameters: One,
		structuredOutputSchema: AgentOutput,
		replay: "safe",
		execute: async ({ watch }, api, context) => {
			const one = { watch, ...(await callerOf(conversations, api, context)) };
			const read = await chord(async (ctx) => (await ctx.get(MonitorAgents, {})).read(one, ctx), context);
			return answered(named(conversations, read));
		},
	});
}

function stopTool(conversations: Conversations) {
	return defineTool({
		name: toolName("stop"),
		description:
			"Stops a watch, killing a followed command, and removes it. A subagent stops its own; the main agent any: a " +
			"subagent whose watch it stops is told, and that watch stays listed as ended. Answers null.",
		parameters: One,
		structuredOutputSchema: nul(),
		execute: async ({ watch }, api, context) => {
			const one = { watch, ...(await callerOf(conversations, api, context)) };
			return answered(await chord(async (ctx) => (await ctx.get(MonitorAgents, {})).stop(one, ctx), context));
		},
	});
}

type Asked = {
	readonly kind: "follow" | "check" | "pr";
	readonly name: string;
	readonly command: string;
	readonly match?: string;
	readonly until?: string;
	readonly every?: number;
	readonly hours?: number;
	readonly restart?: boolean;
};

/** The calling conversation, as `MonitorAgents` takes it. */
async function callerOf(
	conversations: Conversations,
	{ conversationId }: Caller,
	context: Context,
): Promise<{ readonly conversation?: ConversationKey }> {
	const conversation = await conversations.subagent(conversationId, context);
	return conversation === undefined ? {} : { conversation };
}

/** The part of a tool's api that says who calls. */
type Caller = { readonly conversationId: ConversationId };

/** `watch` as the server answered it, its subagent by name. */
function named<W extends ServedWatch>(conversations: Conversations, { conversation, ...watch }: W) {
	const subagent = conversation === "" ? null : (conversations.nameOf(conversation) ?? "a subagent that is gone");
	return { ...watch, subagent };
}

/** Starts the watch `asked` for the calling conversation, in `cwd` from its folder. */
async function start(
	conversations: Conversations,
	asked: Asked,
	cwd: string | undefined,
	api: Caller,
	context: Context,
) {
	const location = await placeOf(conversations, api, cwd, context);
	const watch = { ...asked, location, ...(await callerOf(conversations, api, context)) };
	return named(
		conversations,
		await chord(async (ctx) => (await ctx.get(MonitorAgents, {})).start(watch, ctx), context),
	);
}

/** Where a new watch runs: `cwd` from the calling conversation's folder, on its machine. */
async function placeOf(
	conversations: Conversations,
	{ conversationId }: Caller,
	cwd: string | undefined,
	context: Context,
): Promise<LocationInput> {
	const location = await conversations.location(conversationId, context);
	if (location === undefined)
		throw invalid("args", "monitor: this conversation works on no machine, so nothing can be watched");
	if (cwd === undefined) return location;
	if (cwd.startsWith("~")) throw invalid("args", "monitor: give `cwd` relative or in full, not from `~`");
	const folder = resolvedPath(location.folder, cwd);
	if (folder === undefined) throw invalid("args", `monitor: ${cwd} is no folder's path`);
	return { machine: location.machine, folder };
}
