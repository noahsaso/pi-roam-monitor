// The monitor plugin's kinds. A watch (`noahsaso.monitor.watch`): something watched for an agent of its session, which it
// wakes (the main one, or the subagent that started it); the thing's name is its name, the session it lives in the one it wakes. It is one of three (`WatchKindName`):
// `follow`, a command that runs on and whose output lines are news; `check`, a command run again and again whose changed
// output is; `pr`, a GitHub pull request read again and again. And the monitor tools (`noahsaso.monitor.tools`): which
// of the tools a session's agents get, one switch each; the plugin seeds one in Pi. Data only: every facet imports it.

import {
	bool,
	defineSummary,
	EpochMs,
	editor,
	type IdOf,
	int,
	method,
	nul,
	obj,
	oneOf,
	opt,
	type Static,
	str,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey, LocationInput, toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { COMMAND_MAX, EVERY_MAX, EVERY_MIN, HOURS_MAX, NO_LIMIT, PATTERN_MAX } from "./limits.ts";
import { messages } from "./messages.ts";
import { monitorPlugin } from "./plugin.ts";

/** How a watch looks (see the file's head). */
export const WatchKindName = oneOf("follow", "check", "pr");

/** How a watch looks (see `WatchKindName`). */
export type WatchKindName = Static<typeof WatchKindName>;

/**
 * How a watch stands: `running`, or why it ended: its command `exited`, its `until` matched, its pull request was merged
 * or `closed`, its time was up (`expired`), somebody `stopped` it, it woke the agent too often (`noisy`), its program
 * is gone without an exit code (`lost`), its session was `archived`, it was `moved` out of it, or the agents may no
 * longer work on its machine (`refused`).
 */
const STANDINGS = [
	"running",
	"exited",
	"until",
	"closed",
	"expired",
	"stopped",
	"noisy",
	"lost",
	"archived",
	"moved",
	"refused",
] as const;

/** How a watch stood up to 0.2.0. */
const StandingV1 = oneOf(...STANDINGS);

/** How a watch stands (see `STANDINGS`), or that the subagent it wakes was archived or is gone (`unowned`). */
export const Standing = oneOf(...STANDINGS, "unowned");

/** How a watch stands (see `Standing`). */
export type Standing = Static<typeof Standing>;

/**
 * A watch as its page shows it: what it runs (`command`; a pull request's `owner/repo#12`) and where, its patterns
 * (`""`: none), the seconds between checks (0: it follows), when it started and ends at the latest (0: no limit), how it
 * stands (with the exit code of a command that exited, else -1), and how often it woke the agent and when last (0:
 * never).
 */
const WATCH_STATE = {
	kind: WatchKindName,
	command: str(),
	folder: str(),
	match: str(),
	until: str(),
	every: int(),
	startedAt: EpochMs,
	endsAt: EpochMs,
	standing: StandingV1,
	exitCode: int(),
	wakes: int(),
	wokeAt: EpochMs,
};

/** A watch as 0.1.0 showed it. */
const WatchState = obj(WATCH_STATE);

/** Version 2: whether a followed command runs again once it is lost (`restart`). */
const WatchStateV2 = obj({ ...WATCH_STATE, restart: bool() });

/**
 * Version 3: the conversation it wakes (`conversation`: a subagent's key; `""`: the session's main conversation of the
 * moment), and the standings of today.
 */
const WatchStateV3 = obj({ ...WATCH_STATE, restart: bool(), standing: Standing, conversation: str() });

/** A watch as its page shows it (see `WATCH_STATE`). */
export type WatchState = Static<typeof WatchStateV3>;

/** `watch` as pages opened with 0.2.0 read it. */
export function asV2({ conversation: _conversation, standing, ...watch }: WatchState): Static<typeof WatchStateV2> {
	return { ...watch, standing: standing === "unowned" ? "stopped" : standing };
}

/** `watch` as pages opened with 0.1.0 read it. */
export function asV1(watch: WatchState): Static<typeof WatchState> {
	const { restart: _restart, ...older } = asV2(watch);
	return older;
}

/**
 * What a watch sees, live: its log (a followed command's newest lines, a check's or a pull request's last look; an ended
 * one's last) and when it last looked (0: it follows, or didn't look since the server started).
 */
export const WatchSees = obj({ log: str(), lookedAt: EpochMs });

/** What a watch sees, live (see `WatchSees`). */
export type WatchSees = Static<typeof WatchSees>;

/** What a list might show of a watch up to 0.2.0; `rank` sorts the running ones (0) before the ended (1). */
const WatchSummaryV1 = defineSummary({
	version: 1,
	schema: obj({ rank: int(), kind: WatchKindName, standing: StandingV1 }),
	fields: ["rank"],
});

/** What a list may show of a watch: how it looks and stands, and the conversation it wakes (as `WatchState`'s). */
export const WatchSummary = defineSummary({
	version: 2,
	schema: obj({ rank: int(), kind: WatchKindName, standing: Standing, conversation: str() }),
	fields: ["rank"],
	// Cast: version 1's own shape. Every watch then woke the main conversation.
	migrate: (old) => ({ ...(old as Static<typeof WatchSummaryV1.schema>), conversation: "" }),
});

/** What a list may show of a watch (see `WatchSummary`). */
export type WatchSummary = Static<typeof WatchSummary.schema>;

/**
 * One thing a watch told its agent: the output that says it (its last `lines`, and how many before them were `left`
 * out), how the watch stood after it (with an exited command's code, else -1), and why its checks keep failing (`""`:
 * they don't). A stored format (entries are never migrated): only optional fields may join it.
 */
export type Told = {
	readonly lines: string[];
	readonly left: number;
	readonly standing: Standing;
	readonly exitCode: number;
	readonly failing: string;
	/**
	 * What else happened: its command was lost and runs again (`restarted`), was lost too often to run again (`gaveUp`),
	 * some of its output is gone (`missed`), or the main agent stopped it, a subagent's (`byMain`).
	 */
	readonly note?: "restarted" | "gaveUp" | "missed" | "byMain";
};

/** What a watch's message holds: a type of JSON, so its lists are plain ones. */
export type WokeData = {
	readonly told: Told[];
	/** The subagent it was for, by name, told to the main agent as that one can't be woken any more. */
	readonly subagent?: string;
};

/** A watch's message in the conversation it wakes, drawn for people; the agent reads the same in words. */
export const Woke = monitorPlugin.entry<WokeData>("woke");

/** What a watch was made from in 0.1.0. */
const INPUT = {
	kind: WatchKindName,
	command: str({ min: 1, max: COMMAND_MAX }),
	location: LocationInput,
	match: opt(str({ min: 1, max: PATTERN_MAX })),
	until: opt(str({ min: 1, max: PATTERN_MAX })),
	every: opt(int({ min: EVERY_MIN, max: EVERY_MAX })),
	hours: opt(int({ min: 1, max: HOURS_MAX })),
};

/** What a watch was made from in 0.2.0. */
const INPUT_V2 = { ...INPUT, hours: opt(int({ min: NO_LIMIT, max: HOURS_MAX })), restart: opt(bool()) };

/**
 * The kind of a watch as 0.1.0 had it, kept as the history the next version starts from. Read shows it, Edit stops it.
 * Made in a session, by somebody who may run commands there.
 */
const WatchKindV1 = monitorPlugin.thing("watch", {
	version: 1,
	make: { atLeast: editor },
	state: { watch: WatchState, sees: WatchSees },
	methods: {
		/** Ends it and tells the agent; nothing happens once it ended. */
		stop: method(obj({}), nul()),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["watch", "sees"], atLeast: viewer },
		edit: { label: messages.message("tickEdit"), gives: ["read", "stop"], atLeast: editor },
	},
	/** `every` (seconds) is a check's alone; `hours`: how long it runs at most. */
	input: obj(INPUT),
	summary: WatchSummaryV1,
});

/** Version 2: `hours` 0 is no time limit (then `endsAt` is 0), and a followed command may run again once it is lost. */
const WatchKindV2 = WatchKindV1.evolve((e) => e.state("watch", WatchStateV2), {
	input: obj(INPUT_V2),
});

/** Version 3: the subagent it wakes (`conversation`; left out: the main conversation). */
export const WatchKind = WatchKindV2.evolve((e) => e.state("watch", WatchStateV3), {
	input: obj({ ...INPUT_V2, conversation: opt(ConversationKey) }),
	summary: WatchSummary,
});

/** A watch's id. */
export type WatchId = IdOf<typeof WatchKind>;

/** A watch's id's schema (see `WatchId`). */
export const WatchId = str<WatchId>();

/** The watches of a session, the running ones first, then the oldest: what the box above its composer lists. */
export const Watches = monitorPlugin.selection("watches", {
	kinds: [WatchKind],
	depth: "here",
	sort: [
		{ by: "summary", field: "rank", dir: "asc" },
		{ by: "madeAt", dir: "asc" },
	],
});

/** The monitor tools' switches, in the order Settings shows them. */
export const MONITOR_SWITCHES = ["follow", "check", "pr", "list", "read", "stop"] as const;

/** The monitor tools: one switch per tool. */
export const MonitorToolsKind = monitorPlugin.thing("tools", toolSwitches(MONITOR_SWITCHES, "Monitor tools"));
