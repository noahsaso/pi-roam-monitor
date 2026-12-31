// `MonitorAgents` on the server: the agents' tools' object, admitted for a session's own worker alone. Every act is done
// through the things themselves as those agents (the call's `ctx`), so what they may do is their role's in their
// session; a watch is one living there.

import {
	type Admission,
	allow,
	type Ctx,
	constant,
	deny,
	type FacetHost,
	forbidden,
	idOf,
	invalid,
	type PiRoamPrincipal,
	ThingsList,
	type TickName,
	until,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { type WatchId, WatchKind } from "./contract.ts";
import { ENDED_KEPT, NO_LIMIT, SESSION_ENDED_KEPT } from "./limits.ts";
import { type WatchRow, WatchStore } from "./own.server.ts";
import { MonitorAgents, type ServedWatch } from "./own.ts";
import { monitorPlugin } from "./plugin.ts";

const NOT_WORKER: Admission<never> = deny("monitor: a session's agents only");

/** A watch of the calling session: its row and its thing's name. */
type Mine = { readonly row: WatchRow; readonly name: string };

/** Serves `MonitorAgents` on `host`. */
export function serveAgents(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		MonitorAgents,
		(_params, _principal, { session }, self) => {
			const store = self.get(WatchStore, {});
			// Cast: a session is a workspace, by the same id.
			const workspace = session as unknown as WorkspaceId;

			/** The session's watches, the oldest first. */
			const mine = async (ctx: Ctx<PiRoamPrincipal>): Promise<readonly Mine[]> => {
				const list = await ctx.get(ThingsList, { workspace, kind: WatchKind.name, from: "here" });
				const { rows } = await until(list.list, () => true, ctx);
				const names = new Map(rows.map((row) => [idOf(WatchKind, row), row.name]));
				return (await store.ofSession({ session: workspace }, ctx)).flatMap((row) => {
					const name = names.get(row.watch);
					return name === undefined ? [] : [{ row, name }];
				});
			};

			/** Watch `watch` as conversation `caller` may know it: a subagent its own, the main agent any. */
			const one = async (
				watch: WatchId,
				caller: ConversationKey | undefined,
				ctx: Ctx<PiRoamPrincipal>,
			): Promise<Mine> => {
				const found = visible(await mine(ctx), caller).find(({ row }) => row.watch === watch);
				if (found === undefined)
					throw invalid("args", `monitor: no watch ${watch} here (list shows those you may read and stop)`);
				return found;
			};

			/** The session's workspace with tick `tick`, as its agents. */
			const place = async <T extends TickName<typeof Workspace>>(tick: T, ctx: Ctx<PiRoamPrincipal>) =>
				withTicks(await ctx.get(Workspace, { workspace }), tick) ?? mayNot();

			const remove = async (watch: WatchId, ctx: Ctx<PiRoamPrincipal>) =>
				(await place("move", ctx)).removeThing({ thing: watch }, ctx);

			const withOutput = async (watch: WatchId, caller: ConversationKey | undefined, ctx: Ctx<PiRoamPrincipal>) => {
				const { row, name } = await one(watch, caller, ctx);
				return { ...agentWatch({ row, name }), output: store.seen.value[watch]?.log ?? row.output };
			};

			return {
				start: async ({ name, ...input }, ctx) => {
					const { thing } = await (await place("make", ctx)).makeThing({ kind: WatchKind.name, name, input }, ctx);
					// Cast: the thing just made of the kind.
					const watch = thing as WatchId;
					// Both the kind's `made` and the list of things may learn of it only after this call: neither is waited for.
					await store.stands({ watch }, ctx);
					// Only so many ended ones stay listed: the calling conversation's, and all together.
					const ended = (await mine(ctx)).filter(({ row }) => row.standing !== "running");
					const own = ended.filter(({ row }) => row.conversation === (input.conversation ?? ""));
					const old = new Set([...oldest(own, ENDED_KEPT), ...oldest(ended, SESSION_ENDED_KEPT)]);
					for (const { row } of old) await remove(row.watch, ctx);
					const row = (await store.ofSession({ session: workspace }, ctx)).find((each) => each.watch === watch);
					if (row === undefined) throw invalid("args", `monitor: watch ${watch} was deleted as it started`);
					return { ...agentWatch({ row, name }), output: store.seen.value[watch]?.log ?? row.output };
				},
				list: async ({ conversation }, ctx) => ({
					watches: visible(await mine(ctx), conversation).map(agentWatch),
				}),
				read: ({ watch, conversation }, ctx) => withOutput(watch, conversation, ctx),
				stop: async ({ watch, conversation }, ctx) => {
					const { row } = await one(watch, conversation, ctx);
					// The subagent waits for it: it has to hear that nothing comes any more.
					if (row.standing === "running" && row.conversation !== (conversation ?? ""))
						await store.stop({ watch, by: "main" }, ctx);
					else await remove(watch, ctx);
					return null;
				},
			};
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "worker" ? allow({ session: principal.session }) : NOT_WORKER),
		},
	);
}

/** The watches of `all` conversation `caller` may know: a subagent's own; every one of the session for the main one. */
function visible(all: readonly Mine[], caller: ConversationKey | undefined): readonly Mine[] {
	return caller === undefined ? all : all.filter(({ row }) => row.conversation === caller);
}

/** The oldest of `ended` beyond the last `kept`. */
function oldest(ended: readonly Mine[], kept: number): readonly Mine[] {
	return ended.slice(0, Math.max(0, ended.length - kept));
}

/** Refuses agents their session gives no Editor's role. */
function mayNot(): never {
	throw forbidden(
		`${monitorPlugin.name}: this session's agents may not do this here: their role in it is below Editor`,
	);
}

/** A watch as the agents see it. */
function agentWatch({ row, name }: Mine): ServedWatch {
	return {
		watch: row.watch,
		name,
		kind: row.kind,
		command: row.command,
		standing: row.standing,
		exitCode: row.standing === "exited" ? row.exitCode : null,
		started: new Date(row.startedAt).toISOString(),
		ends: row.endsAt === NO_LIMIT ? null : new Date(row.endsAt).toISOString(),
		restart: row.restart,
		conversation: row.conversation,
		wakes: row.wakes,
	};
}
