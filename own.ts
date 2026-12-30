// What the monitor plugin's own facets share and nobody else uses: the server object the agents' tools call
// (`MonitorAgents`), and a watch as they see it.

import {
	arr,
	bool,
	described,
	int,
	method,
	nul,
	obj,
	opt,
	Server,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey, LocationInput } from "@earendil-works/pi-roam/v1/harness";
import { Standing, WatchId, WatchKindName } from "./contract.ts";
import { COMMAND_MAX, EVERY_MAX, EVERY_MIN, HOURS_MAX, NAME_MAX, NO_LIMIT, PATTERN_MAX } from "./limits.ts";
import { monitorPlugin } from "./plugin.ts";

const AGENT_WATCH = {
	watch: described(WatchId, "The watch's id: what read and stop take."),
	name: str(),
	kind: WatchKindName,
	command: described(str(), "What it runs; a pull request's owner/repo#number."),
	standing: described(Standing, "running, or why it ended."),
	exitCode: described(union([int(), nul()]), "The exit code of a followed command that exited."),
	started: str(),
	ends: described(union([str(), nul()]), "When it ends at the latest; null: no time limit."),
	restart: described(bool(), "Whether a followed command runs again once it is lost."),
	wakes: described(int(), "How often it woke you."),
};

/** The subagent a watch wakes, as the agents see it. */
const SUBAGENT = {
	subagent: described(union([str(), nul()]), "The subagent that started it and is woken; null: the main agent."),
};

/** A watch as the agents see it. */
export const AgentWatch = obj({ ...AGENT_WATCH, ...SUBAGENT });

/** A watch as the agents see it (see `AgentWatch`). */
export type AgentWatch = Static<typeof AgentWatch>;

/** A watch with what it printed lately. */
export const AgentOutput = obj({ ...AGENT_WATCH, ...SUBAGENT, output: str() });

/** The conversation a watch wakes, as the server knows it (`""`: the main one); the worker names its subagent. */
const WAKES = { conversation: str() };

/** A watch as the server answers it. */
export const ServedWatch = obj({ ...AGENT_WATCH, ...WAKES });

/** A watch as the server answers it (see `ServedWatch`). */
export type ServedWatch = Static<typeof ServedWatch>;

/** A watch with what it printed lately, as the server answers it. */
const ServedOutput = obj({ ...AGENT_WATCH, ...WAKES, output: str() });

/** The conversation that calls: a subagent's; left out: the main one. */
const CALLER = { conversation: opt(ConversationKey) };

/** A new watch as the tools ask for it. */
export const NewWatch = obj({
	name: str({ min: 1, max: NAME_MAX }),
	kind: WatchKindName,
	command: str({ min: 1, max: COMMAND_MAX }),
	location: LocationInput,
	match: opt(str({ min: 1, max: PATTERN_MAX })),
	until: opt(str({ min: 1, max: PATTERN_MAX })),
	every: opt(int({ min: EVERY_MIN, max: EVERY_MAX })),
	hours: opt(int({ min: NO_LIMIT, max: HOURS_MAX })),
	restart: opt(bool()),
	...CALLER,
});

const One = obj({ watch: WatchId, ...CALLER });

/**
 * The watches living in the calling session, for its own worker alone (the agents' tools), each act done as those
 * agents. Another session's is refused as unknown, and to a subagent another conversation's. `stop` removes the watch, a
 * running one without a word; a subagent's that the main agent stops ends and stays, as that subagent is told.
 */
export const MonitorAgents = monitorPlugin.remote("agents", {
	version: 3,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ session: SessionId }),
	state: {},
	methods: {
		start: method(NewWatch, ServedOutput),
		list: method(obj(CALLER), obj({ watches: arr(ServedWatch) })),
		read: method(One, ServedOutput),
		stop: method(One, nul()),
	},
});
