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
import { LocationInput } from "@earendil-works/pi-roam/v1/harness";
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

/** A watch as the agents see it. */
export const AgentWatch = obj(AGENT_WATCH);

/** A watch as the agents see it (see `AgentWatch`). */
export type AgentWatch = Static<typeof AgentWatch>;

/** A watch with what it printed lately. */
export const AgentOutput = obj({ ...AGENT_WATCH, output: str() });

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
});

const One = obj({ watch: WatchId });

/**
 * The watches living in the calling session, for its own worker alone (the agents' tools), each act done as those
 * agents. Another session's is refused as unknown. `stop` removes the watch; a running one ends without a word.
 */
export const MonitorAgents = monitorPlugin.remote("agents", {
	version: 2,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ session: SessionId }),
	state: {},
	methods: {
		start: method(NewWatch, AgentOutput),
		list: method(obj({}), obj({ watches: arr(AgentWatch) })),
		read: method(One, AgentOutput),
		stop: method(One, nul()),
	},
});
