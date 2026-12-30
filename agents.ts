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
import { type WatchId, WatchKind } from "./contract.ts";
import { ENDED_KEPT, NO_LIMIT } from "./limits.ts";
import { type WatchRow, WatchStore } from "./own.server.ts";
import { type AgentWatch, MonitorAgents } from "./own.ts";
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

			const one = async (watch: WatchId, ctx: Ctx<PiRoamPrincipal>): Promise<Mine> => {
				const found = (await mine(ctx)).find(({ row }) => row.watch === watch);
				if (found === undefined)
					throw invalid("args", `monitor: no watch ${watch} here (list shows this session's watches)`);
				return found;
			};

			/** The session's workspace with tick `tick`, as its agents. */
			const place = async <T extends TickName<typeof Workspace>>(tick: T, ctx: Ctx<PiRoamPrincipal>) =>
				withTicks(await ctx.get(Workspace, { workspace }), tick) ?? mayNot();

			const remove = async (watch: WatchId, ctx: Ctx<PiRoamPrincipal>) =>
				(await place("move", ctx)).removeThing({ thing: watch }, ctx);

			const withOutput = async (watch: WatchId, ctx: Ctx<PiRoamPrincipal>) => {
				const { row, name } = await one(watch, ctx);
				return { ...agentWatch({ row, name }), output: store.seen.value[watch]?.log ?? row.output };
			};

			return {
				start: async ({ name, ...input }, ctx) => {
					const { thing } = await (await place("make", ctx)).makeThing({ kind: WatchKind.name, name, input }, ctx);
					// Cast: the thing just made of the kind.
					const watch = thing as WatchId;
					const ended = (await mine(ctx)).filter(({ row }) => row.standing !== "running");
					for (const { row } of ended.slice(0, Math.max(0, ended.length - ENDED_KEPT)))
						await remove(row.watch, ctx);
					return withOutput(watch, ctx);
				},
				list: async (_args, ctx) => ({ watches: (await mine(ctx)).map(agentWatch) }),
				read: ({ watch }, ctx) => withOutput(watch, ctx),
				stop: async ({ watch }, ctx) => {
					await one(watch, ctx);
					await remove(watch, ctx);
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

/** Refuses agents their session gives no Editor's role. */
function mayNot(): never {
	throw forbidden(
		`${monitorPlugin.name}: this session's agents may not do this here: their role in it is below Editor`,
	);
}

/** A watch as the agents see it. */
function agentWatch({ row, name }: Mine): AgentWatch {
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
		wakes: row.wakes,
	};
}
