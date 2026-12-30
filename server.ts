// The monitor plugin on the server: the watch kind over its store (`store.ts`, which also runs them), the agents'
// object their tools call (`agents.ts`), the Selection the box above the composer lists, and the tools kind's switches.

import { defineFacet, epochOf, invalid, sessionOf } from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { callerOf, serveSelections, Things, thingServer, WorkspaceKindOf } from "@earendil-works/pi-roam/v1/server";
import { checkMachine, machineAnswer } from "@earendil-works/pi-roam/v1/server/environments";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { serveAgents } from "./agents.ts";
import {
	asV1,
	asV2,
	MONITOR_SWITCHES,
	MonitorToolsKind,
	Watches,
	WatchKind,
	type WatchSees,
	type WatchState,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { type WatchRow, WatchStore } from "./own.server.ts";
import { monitorPlugin } from "./plugin.ts";
import { serveStore } from "./store.ts";

/** The monitor tools' switches, a value per thing (`switchesValue`). */
const MonitorSwitches = monitorPlugin.thingValue(MonitorToolsKind, "switches", switchesValue(MONITOR_SWITCHES));

export default defineFacet((host) => {
	serveToolSwitches(host, MonitorToolsKind, MONITOR_SWITCHES, MonitorSwitches);
	serveStore(host);
	serveAgents(host);
	serveSelections(host, [Watches]);
	thingServer(host, WatchKind, {
		implement: ({ thing, self }) => {
			const store = self.get(WatchStore, {});
			const read = self.liveQuery(store.rows.one, { watch: thing }, { first: 1 });
			return {
				watch: () => self.derive([read], ([{ rows }]) => (rows[0] === undefined ? GONE : stateOf(rows[0]))),
				sees: () =>
					self.derive(
						[store.seen, read],
						([seen, { rows }]): WatchSees => seen[thing] ?? { log: rows[0]?.output ?? "", lookedAt: epochOf(0) },
					),
				stop: (_args, ctx) => store.stop({ watch: thing, by: "person" }, ctx),
			};
		},
		// Pages opened with an older version read a watch without what came later.
		accepts: { 1: { state: { watch: asV1 } }, 2: { state: { watch: asV2 } } },
		/** Starts it before the commit that makes it: in a session only, by somebody who may run commands there. */
		making: async ({ thing, workspace, input, by }, ctx) => {
			if ((await ctx.get(WorkspaceKindOf, { workspace })).kind.value !== SessionWorkspace.name) throw NOT_A_SESSION;
			const { machine } = input.location;
			const maker = callerOf(by);
			const things = await ctx.get(Things, {});
			checkMachine(machine, maker, await machineAnswer(things, workspace, machine, maker, ctx));
			// It wakes the session's agents with what the machine says: they need the right to work there too.
			const agents = { kind: "agent", session: sessionOf(workspace) } as const;
			checkMachine(machine, agents, await machineAnswer(things, workspace, machine, agents, ctx));
			await (await ctx.get(WatchStore, {})).prepare({ watch: thing, session: workspace, ...input }, ctx);
		},
		made: async ({ thing }, ctx) => {
			await (await ctx.get(WatchStore, {})).stands({ watch: thing }, ctx);
		},
		deleted: async (thing, ctx) => {
			await (await ctx.get(WatchStore, {})).clear({ watch: thing }, ctx);
		},
	});
});

/** `row` as its thing shows it. */
function stateOf({ watch: _watch, session: _session, output: _output, ...state }: WatchRow): WatchState {
	return state;
}

/** A watch whose row went (its thing is going). */
const GONE: WatchState = {
	kind: "check",
	command: "",
	folder: "",
	match: "",
	until: "",
	every: 0,
	startedAt: epochOf(0),
	endsAt: epochOf(0),
	standing: "stopped",
	exitCode: -1,
	wakes: 0,
	wokeAt: epochOf(0),
	restart: false,
	conversation: "",
};

const NOT_A_SESSION = invalid("args", "monitor: a watch lives in a session, whose agent it wakes: make it there", {
	message: messages.message("notASession"),
});
