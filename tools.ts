// The agents' monitor tools (`noahsaso__monitor__tools__<verb>`), behind code mode in the tools kind's namespace, the
// main conversation's only (a watch wakes that one). Each call holds the server's `MonitorAgents` for its call scope.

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
import type { Location, LocationInput } from "@earendil-works/pi-roam/v1/harness";
import { type ConversationId, chord } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import { MonitorToolsKind, WatchId } from "./contract.ts";
import { COMMAND_MAX, EVERY_MAX, EVERY_MIN, HOURS_MAX, NAME_MAX, NO_LIMIT, PATTERN_MAX } from "./limits.ts";
import { AgentOutput, AgentWatch, MonitorAgents } from "./own.ts";

/** The namespace's one line in every request's `codemode` section. */
export const MONITOR_DESCRIPTION =
	"Monitors: get woken the moment something happens (a pull request changes, a log line or job appears, a command's " +
	"output changes) instead of scheduling repeated checks or sleeping.";

/** What every monitor tool needs, on demand (`api("noahsaso__monitor__tools")`). Under code mode's 400 characters. */
export const MONITOR_INSTRUCTIONS =
	"A watch runs in the background, also while you are idle, and sends you a message when something happens: start it, " +
	"then go on or end your turn; never poll or sleep for it. People see the running ones above the composer. Stop a " +
	"watch you no longer need.";

/** Where a conversation works now; none when it works nowhere. */
export type LocationOf = (conversation: ConversationId, context: Context) => Promise<Location | undefined>;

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

/** The monitor tools, by verb; `locationOf` places a new watch. */
export function monitorTools(locationOf: LocationOf) {
	return [followTool(locationOf), checkTool(locationOf), prTool(locationOf), listTool(), readTool(), stopTool()];
}

function followTool(locationOf: LocationOf) {
	return defineTool({
		name: toolName("follow"),
		description:
			"Runs a shell command in the background and wakes you with its new output lines (gathered, at most one message " +
			"every 5 s) and when it exits, with its exit code. For logs (`tail -n 0 -F app.log`), streams and long jobs. " +
			"Give `match` unless every line matters: a watch that wakes you more than 20 times in 10 minutes is stopped. " +
			"In a pipe, make filters write at once (`grep --line-buffered`), or use `match`. It outlives restarts of Pi. At " +
			"most 10 watches run in a session. Answers the watch.",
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
		scope: "main",
		execute: async ({ cwd, ...asked }, api, context) =>
			answered(await start({ kind: "follow", ...asked }, await placeOf(locationOf, api, cwd, context), context)),
	});
}

function checkTool(locationOf: LocationOf) {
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
		scope: "main",
		execute: async ({ cwd, ...asked }, api, context) =>
			answered(await start({ kind: "check", ...asked }, await placeOf(locationOf, api, cwd, context), context)),
	});
}

function prTool(locationOf: LocationOf) {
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
		scope: "main",
		execute: async ({ pr, name, cwd, ...asked }, api, context) =>
			answered(
				await start(
					{ kind: "pr", name: name ?? `PR ${pr}`.slice(0, NAME_MAX), command: pr, ...asked },
					await placeOf(locationOf, api, cwd, context),
					context,
				),
			),
	});
}

function listTool() {
	return defineTool({
		name: toolName("list"),
		description: "Lists this session's watches, the oldest first: the running ones and the last that ended.",
		parameters: obj({}),
		structuredOutputSchema: obj({ watches: arr(AgentWatch) }),
		replay: "safe",
		scope: "main",
		execute: async (_args, _api, context) =>
			answered(await chord(async (ctx) => (await ctx.get(MonitorAgents, {})).list({}, ctx), context)),
	});
}

function readTool() {
	return defineTool({
		name: toolName("read"),
		description:
			"Reads a watch and its log: a followed command's newest lines (matching or not; the last 200, at most 16K " +
			"characters), a check's or pull request's last output.",
		parameters: One,
		structuredOutputSchema: AgentOutput,
		replay: "safe",
		scope: "main",
		execute: async (args, _api, context) =>
			answered(await chord(async (ctx) => (await ctx.get(MonitorAgents, {})).read(args, ctx), context)),
	});
}

function stopTool() {
	return defineTool({
		name: toolName("stop"),
		description: "Stops a watch, killing a followed command, and removes it. Answers null.",
		parameters: One,
		structuredOutputSchema: nul(),
		scope: "main",
		execute: async (args, _api, context) =>
			answered(await chord(async (ctx) => (await ctx.get(MonitorAgents, {})).stop(args, ctx), context)),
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

function start(asked: Asked, location: LocationInput, context: Context) {
	return chord(async (ctx) => (await ctx.get(MonitorAgents, {})).start({ ...asked, location }, ctx), context);
}

/** Where a new watch runs: `cwd` from the calling conversation's folder, on its machine. */
async function placeOf(
	locationOf: LocationOf,
	{ conversationId }: { readonly conversationId: ConversationId },
	cwd: string | undefined,
	context: Context,
): Promise<LocationInput> {
	const location = await locationOf(conversationId, context);
	if (location === undefined)
		throw invalid("args", "monitor: this conversation works on no machine, so nothing can be watched");
	if (cwd === undefined) return location;
	if (cwd.startsWith("~")) throw invalid("args", "monitor: give `cwd` relative or in full, not from `~`");
	const folder = resolvedPath(location.folder, cwd);
	if (folder === undefined) throw invalid("args", `monitor: ${cwd} is no folder's path`);
	return { machine: location.machine, folder };
}
