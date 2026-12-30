// The monitor plugin's server object its own server files share: the store, which keeps what a watch is beyond its
// thing and runs it (`store.ts`).

import {
	arr,
	bool,
	EpochMs,
	int,
	map,
	method,
	nul,
	obj,
	oneOf,
	opt,
	queries,
	type Static,
	str,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey, LocationInput } from "@earendil-works/pi-roam/v1/harness";
import { Standing, WatchId, WatchKindName, WatchSees } from "./contract.ts";
import { monitorPlugin } from "./plugin.ts";

/** A watch as the store's readers get it: `WatchState`'s fields, its id, its session, and the output it told last. */
export const WatchRow = obj({
	watch: WatchId,
	session: WorkspaceId,
	kind: WatchKindName,
	command: str(),
	folder: str(),
	match: str(),
	until: str(),
	every: int(),
	startedAt: EpochMs,
	endsAt: EpochMs,
	standing: Standing,
	exitCode: int(),
	wakes: int(),
	wokeAt: EpochMs,
	restart: bool(),
	conversation: str(),
	output: str(),
});

/** A watch as the store's readers get it (see `WatchRow`). */
export type WatchRow = Static<typeof WatchRow>;

const One = obj({ watch: WatchId });

/**
 * The watches, one store per Pi, and what runs them. `prepare` starts a new thing's watch before the commit that makes
 * it, so one that can't start makes nothing; it wakes nobody until `stands`, and `clear` ends and forgets it: the
 * kind's hooks. `stop` ends one and tells its agent. It checks no caller: the things layer admits them, and the kind's
 * `making` checks the maker's right to run commands on the machine.
 */
export const WatchStore = monitorPlugin.local("store", {
	// Nothing of it is stored: only this plugin holds it.
	version: 3,
	params: {},
	members: {
		rows: queries(WatchRow, { one: One }),
		/** What the running watches see now, by their ids. */
		seen: map(WatchSees),
		ofSession: method(obj({ session: WorkspaceId }), arr(WatchRow)),
		prepare: method(
			obj({
				watch: WatchId,
				session: WorkspaceId,
				kind: WatchKindName,
				command: str(),
				location: LocationInput,
				match: opt(str()),
				until: opt(str()),
				every: opt(int()),
				hours: opt(int()),
				restart: opt(bool()),
				conversation: opt(ConversationKey),
			}),
			nul(),
		),
		stands: method(One, nul()),
		stop: method(obj({ watch: WatchId, by: oneOf("person", "main") }), nul()),
		clear: method(One, nul()),
	},
});

/** What the running watches see now, by watch (the store's `seen`). */
export type Seen = Record<string, WatchSees>;
