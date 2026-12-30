// The watches' store on the server (`WatchStore`, one per Pi: empty params, so it lives as long as the server) and what
// runs them. One table keeps what a watch is beyond its thing: what it watches, how it stands, what it saw last (`seen`,
// what the next look is compared with; `told`, how far a followed output was told) and the message not sent yet
// (`outbox`, `Told`s as JSON, numbered by `sent`). Each running one is a `LiveWatch`, made at its start and again at the server's:
// followed programs run on meanwhile in their machine's kept terminals, checks look again at once.
//
// A watch starts before the commit that makes its thing (`prepare`), so a command that fails makes nothing, and tells
// nothing until that commit stood (`stands`). A timer looks now and then for the ends nobody calls: the time limit, an
// archived session, a right taken back.
//
// The store checks no caller: the things layer admits whoever calls a watch's methods.

import {
	and,
	bool,
	type Ctx,
	EpochMs,
	epochNow,
	epochOf,
	eq,
	evolveTable,
	type FacetHost,
	int,
	invalid,
	isChordError,
	type PiRoamPrincipal,
	query,
	reportError,
	sessionOf,
	str,
	ThingPlace,
	until,
	untilAborted,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import type { Location } from "@earendil-works/pi-roam/v1/harness";
import { placedFolder, ServerRuntime, setRowFacts, ThingKinds, Things } from "@earendil-works/pi-roam/v1/server";
import {
	type KeptTerminals,
	MachineConnections,
	type MachineHost,
	machineAnswer,
	machineAvailable,
	reachMachine,
} from "@earendil-works/pi-roam/v1/server/environments";
import { SAID_MAX, SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import {
	type Standing,
	WatchId,
	WatchKind,
	type WatchKindName,
	type WatchSees,
	type WatchSummary,
	Woke,
} from "./contract.ts";
import { codeOf, followAgain, startFollowing } from "./follow.ts";
import { pullRequestOf, pullRequestText } from "./github.ts";
import { EVERY_DEFAULT, HOURS_DEFAULT, NO_LIMIT, PR_HOURS_DEFAULT, paced, RUNNING_MAX, SWEEP_MS } from "./limits.ts";
import { filterOf, patternOf } from "./lines.ts";
import { LiveWatch, type Sent, untold, type WatchDeps } from "./live-watch.ts";
import { messages } from "./messages.ts";
import { type Seen, type WatchRow, WatchStore } from "./own.server.ts";
import { monitorPlugin } from "./plugin.ts";
import { findPullRequest, look } from "./probe.ts";
import { repeat } from "./repeat.ts";
import { wakeText } from "./wake-text.ts";

/** One row per watch as 0.1.0 kept it; `kept`: its kept terminal's id (`""`: none). */
const RowsV1 = monitorPlugin.table("watches", {
	version: 1,
	columns: {
		watch: WatchId,
		session: WorkspaceId,
		stands: bool(),
		kind: str<WatchKindName>(),
		command: str(),
		machine: str<MachineId>(),
		folder: str(),
		match: str(),
		until: str(),
		every: int(),
		startedAt: EpochMs,
		endsAt: EpochMs,
		standing: str<Standing>(),
		exitCode: int(),
		kept: str(),
		told: int(),
		seen: str(),
		output: str(),
		outbox: str(),
		sent: int(),
		wakes: int(),
		wokeAt: EpochMs,
	},
	key: ["watch"],
	indexes: { by_session: ["session", "standing"] },
});

/** Version 2: whether a followed command runs again once it is lost; an `endsAt` of 0 is no time limit. */
const Rows = evolveTable(RowsV1, (t) => t.add("restart", bool({ default: false })));

/** A watch as the store keeps it. */
export type StoredWatch = WatchRow & {
	readonly stands: boolean;
	readonly machine: MachineId;
	readonly kept: string;
	readonly told: number;
	readonly seen: string;
	readonly outbox: string;
	readonly sent: number;
};

/** How often what a watch sees is told on, at most: a program printing fast changes it at every line. */
const SAW_MS = 500;

/** Serves `WatchStore` on `host`. */
export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(WatchStore, (_params, self) => {
		const rows = self.table(Rows);
		const things = self.get(Things, {});
		const kinds = self.registry(ThingKinds);
		const machines = self.registry(MachineConnections);
		const runtime = self.registry(ServerRuntime);
		const shown = self.writable<Seen>({});
		/** The running watches, and the timers that end with this attempt. */
		const running = self.open(
			async () => ({
				lives: new Map<WatchId, LiveWatch>(),
				/** The kept terminals each was attached through last: closes its program once its session is gone. */
				through: new Map<WatchId, KeptTerminals>(),
				saw: new Set<LiveWatch>(),
				timers: new Set<ReturnType<typeof setTimeout>>(),
			}),
			({ lives, timers }) => {
				for (const live of lives.values()) live.release();
				for (const timer of timers) clearTimeout(timer);
			},
		);
		/** The attempt's context, for work no call carries. */
		const started = new Promise<Ctx<PiRoamPrincipal>>((resolve) =>
			self.onLive(async (ctx) => {
				resolve(ctx);
				await untilAborted(ctx);
			}),
		);

		/** Calls `run` in `ms`, unless the attempt ends before. */
		const later = (ms: number, run: () => void) => {
			const { timers } = running.value;
			const timer = setTimeout(() => {
				timers.delete(timer);
				run();
			}, ms);
			timers.add(timer);
		};

		const commit = (watch: WatchId, change: Partial<StoredWatch>, ctx: Ctx<PiRoamPrincipal>) =>
			self.tx(async (tx): Promise<StoredWatch | undefined> => {
				const row = await tx.get(rows, { watch });
				if (row === undefined) return undefined;
				tx.update(rows, { watch }, change);
				// Cast: a change gives a field its value, never `undefined`.
				return { ...row, ...change } as StoredWatch;
			}, ctx);

		/** Machine `machine` as the server reaches it from `session`. */
		const reach = (session: WorkspaceId, machine: MachineId, ctx: Ctx<PiRoamPrincipal>) =>
			reachMachine(things, machines.value, session, machine, ctx);

		/** The scope of this plugin's kept terminals on every machine. */
		const scopeOf = async (ctx: Ctx<PiRoamPrincipal>) => `${monitorPlugin.id("kept")}:${await things.pi({}, ctx)}`;

		/** Kills `row`'s program and forgets its kept output. */
		const closeProgram = async (row: StoredWatch, ctx: Ctx<PiRoamPrincipal>): Promise<void> => {
			if (row.kept === "") return;
			const scope = await scopeOf(ctx);
			const { through } = running.value;
			const close = async (terminals: KeptTerminals | undefined): Promise<boolean> => {
				if (terminals === undefined) return false;
				try {
					await terminals.close(scope, row.kept);
				} catch (error) {
					// Gone already is closed; a dropped connection is tried through a new one.
					if (codeOf(error) !== "ENOENT") return false;
				}
				return true;
			};
			const closed =
				(await close(through.get(row.watch))) ||
				(await close((await reach(row.session, row.machine, ctx).catch(() => undefined))?.terminals)) ||
				// Its session gone, a machine of Pi's own is still reached from there.
				(await close((await reach(await things.pi({}, ctx), row.machine, ctx).catch(() => undefined))?.terminals));
			// One that can't be closed now is tried again at the next start.
			if (closed) {
				through.delete(row.watch);
				await commit(row.watch, { kept: "" }, ctx);
			}
		};

		/** Sends `row`'s outbox to its session's agent, as the plugin. */
		const send = (row: StoredWatch, ctx: Ctx<PiRoamPrincipal>): Promise<Sent> =>
			runtime.value.host.root(async (root): Promise<Sent> => {
				const name = await (await root.get(Things, {})).nameOf({ thing: row.watch }, root);
				if (name === null) return "gone";
				const place = await placeOf(row.watch, root);
				if (place === undefined) return "archived";
				if (place !== row.session) return "moved";
				const told = untold(row.outbox);
				await (await root.get(SessionControl, { session: sessionOf(row.session) })).send(
					{
						text: told
							.map((each) => wakeText({ ...row, name }, each))
							.join("\n\n")
							.slice(-SAID_MAX),
						entry: { kind: Woke.kind, data: { told } },
						author: { kind: "plugin", plugin: monitorPlugin.name, name: `Monitor: ${name}` },
						requestId: `monitor:${row.watch}:${row.sent}`,
						// The agent hears it at its next step, not only once its work is done.
						whenBusy: "steer",
					},
					root,
				);
				return "sent";
			}, ctx);

		/** Publishes how `row` stands to the lists. */
		const publish = async (row: StoredWatch, ctx: Ctx<PiRoamPrincipal>): Promise<void> => {
			try {
				await until(kinds, (known) => known.has(WatchKind.name), ctx);
				await setRowFacts(things, WatchKind, { row: row.watch, summary: summaryOf(row) }, ctx);
			} catch (error) {
				// Deleted or archived meanwhile, or the server stops.
				if (ctx.abortSignal?.aborted === true || (await things.nameOf({ thing: row.watch }, ctx)) === null) return;
				reportError(`monitor: ${row.watch}'s summary`, error, ctx);
			}
		};

		/** Tells on what the watches in `saw` see now. */
		const show = () => {
			const { saw, lives } = running.value;
			const now: Record<string, WatchSees> = { ...shown.value };
			for (const live of saw) if (lives.get(live.row.watch) === live) now[live.row.watch] = live.sees;
			saw.clear();
			shown.set(now);
		};

		const depsOf = (ctx: Ctx<PiRoamPrincipal>): WatchDeps => ({
			ctx,
			commit: (watch, change) => commit(watch, change, ctx),
			send: (row) => send(row, ctx),
			closeProgram: (row) => closeProgram(row, ctx),
			saw: (live) => {
				const { saw } = running.value;
				if (saw.size === 0) later(SAW_MS, show);
				saw.add(live);
			},
			ended: (watch) => {
				const live = running.value.lives.get(watch);
				if (live !== undefined) void publish(live.row, ctx);
				forget(watch);
			},
		});

		/** Lets go of watch `watch` here. */
		const forget = (watch: WatchId) => {
			running.value.lives.delete(watch);
			if (shown.value[watch] === undefined) return;
			const { [watch]: _gone, ...others } = shown.value;
			shown.set(others);
		};

		/** Where `row`'s source works. */
		const atOf = (
			row: Pick<StoredWatch, "watch" | "session" | "machine">,
			scope: string,
			ctx: Ctx<PiRoamPrincipal>,
		) => ({
			reach: () => reach(row.session, row.machine, ctx),
			scope,
			ctx,
			through: (terminals: KeptTerminals) => void running.value.through.set(row.watch, terminals),
		});

		/** Runs a stored watch again after a start of the server. */
		const resume = async (row: StoredWatch, ctx: Ctx<PiRoamPrincipal>): Promise<void> => {
			const live = new LiveWatch(row, depsOf(ctx));
			if (row.standing !== "running") {
				// It ended and a stop came before all of it was done.
				await live.resend();
				await closeProgram(row, ctx);
				return;
			}
			running.value.lives.set(row.watch, live);
			void live.resend();
			const at = atOf(row, await scopeOf(ctx), ctx);
			if (row.kind === "follow") followAgain(live, at);
			else repeat(live, at, 0);
		};

		/** The watches whose machine the agents might not use as the last sweep looked. */
		const refused = new WeakSet<LiveWatch>();

		/** Ends the watches nobody else ends: their time is up, their session archived, the agents' right gone. */
		const sweep = async (ctx: Ctx<PiRoamPrincipal>): Promise<void> => {
			const lives = [...running.value.lives.values()].filter((live) => live.row.stands && !live.over);
			if (lives.length === 0) return;
			const sessions = [...new Set(lives.map((live) => live.row.session))];
			const lines = await things.archivedOf({ workspaces: sessions }, ctx);
			const there = new Set(lines.filter(({ archived }) => !archived).map(({ workspace }) => workspace));
			for (const live of lives) {
				const { session, machine, endsAt } = live.row;
				if (!there.has(session)) void live.end("archived");
				else if (endsAt !== NO_LIMIT && endsAt <= Date.now()) void live.end("expired");
				else {
					const agents = { kind: "agent", session: sessionOf(session) } as const;
					const available = machineAvailable(agents, await machineAnswer(things, session, machine, agents, ctx));
					// Twice in a row: a plugin loaded anew may answer nothing for a moment.
					if (available) refused.delete(live);
					else if (refused.has(live)) void live.end("refused");
					else refused.add(live);
				}
			}
		};

		self.onLive(async (ctx) => {
			const all = await self.tx(async (tx) => {
				const found: StoredWatch[] = [];
				for await (const row of tx.rows(rows, query(Rows))) found.push(row);
				return found;
			}, ctx);
			for (const stored of all) {
				let row = stored;
				if (!row.stands) {
					// Whether the commit that makes it stood before the stop.
					if ((await things.nameOf({ thing: row.watch }, ctx)) === null) {
						await clear(row.watch, ctx);
						continue;
					}
					row = (await commit(row.watch, { stands: true }, ctx)) ?? row;
				}
				void publish(row, ctx);
				if (row.standing !== "running" && row.outbox === "" && row.kept === "") continue;
				// One prepared by a call meanwhile runs already.
				if (running.value.lives.has(row.watch)) continue;
				void resume(row, ctx).catch((error: unknown) => {
					if (ctx.abortSignal?.aborted !== true) reportError(`monitor: resuming ${row.watch}`, error, ctx);
				});
			}
		});
		self.onLive(async (ctx) => {
			const round = () =>
				later(paced(SWEEP_MS), () => {
					sweep(ctx)
						.catch((error: unknown) => {
							if (ctx.abortSignal?.aborted !== true)
								reportError("monitor: looking after the watches", error, ctx);
						})
						.finally(() => {
							if (ctx.abortSignal?.aborted !== true) round();
						});
				});
			round();
			await untilAborted(ctx);
		});

		/** Ends watch `watch` without a word and forgets it. */
		const clear = async (watch: WatchId, ctx: Ctx<PiRoamPrincipal>): Promise<void> => {
			const { lives, through } = running.value;
			lives.get(watch)?.release();
			forget(watch);
			const row = await self.tx((tx) => tx.get(rows, { watch }), ctx);
			if (row !== undefined) {
				await closeProgram(row, ctx);
				await self.tx((tx) => {
					tx.delete(rows, { watch });
				}, ctx);
			}
			through.delete(watch);
		};

		return {
			rows: self.queries(
				rows,
				{ map: rowOf },
				{ one: ({ watch }: { watch: WatchId }) => query(Rows).where((row) => eq(row.watch, watch)) },
			),
			seen: self.derive([shown], ([now]) => now),
			ofSession: ({ session }, ctx) =>
				self.tx(async (tx) => {
					const found: WatchRow[] = [];
					// Index `by_session`.
					for await (const row of tx.rows(
						rows,
						query(Rows).where((row) => and(eq(row.session, session), eq(row.stands, true))),
					))
						found.push(rowOf(row));
					return found.sort((a, b) => a.startedAt - b.startedAt);
				}, ctx),
			prepare: async ({ watch, session, kind, location, match = "", until = "", ...asked }, callCtx) => {
				for (const pattern of [match, until]) if (patternOf(pattern).kind === "bad") throw badPattern(pattern);
				// Its program outlives the call: it runs under the store's own context.
				const ctx = await started;
				const { host, folder } = await placed(session, location, callCtx);
				const command = kind === "pr" ? await pullRequest(host, asked.command, folder, callCtx) : asked.command;
				const now = epochNow();
				const hours = asked.hours ?? (kind === "pr" ? PR_HOURS_DEFAULT : HOURS_DEFAULT);
				const seen = kind === "follow" ? "" : await firstLook(host, kind, command, folder, until, callCtx);
				const row: StoredWatch = {
					watch,
					session,
					stands: false,
					kind,
					command,
					machine: location.machine,
					folder,
					match,
					until,
					every: kind === "follow" ? 0 : (asked.every ?? EVERY_DEFAULT),
					startedAt: now,
					endsAt: epochOf(hours === NO_LIMIT ? NO_LIMIT : now + paced(hours * 3_600_000)),
					standing: "running",
					exitCode: -1,
					kept: "",
					told: 0,
					seen,
					// Its first look is there to read at once.
					output: seen,
					outbox: "",
					sent: 0,
					wakes: 0,
					wokeAt: epochOf(0),
					restart: kind === "follow" && asked.restart === true,
				};
				await self.tx(async (tx) => {
					let others = 0;
					for await (const _ of tx.rows(
						rows,
						query(Rows).where((row) => and(eq(row.session, session), eq(row.standing, "running"))),
					))
						others++;
					if (others >= RUNNING_MAX) throw TOO_MANY;
					tx.put(rows, row);
				}, callCtx);
				const live = new LiveWatch(row, depsOf(ctx));
				running.value.lives.set(watch, live);
				const at = atOf(row, await scopeOf(ctx), ctx);
				if (kind !== "follow") {
					live.looked(row.seen.split("\n"));
					repeat(live, at);
					return null;
				}
				if (host.terminals === undefined) throw NOT_KEPT;
				const kept = await startFollowing(live, host.terminals, at);
				live.row = { ...live.row, kept };
				await commit(watch, { kept }, ctx);
				return null;
			},
			stands: async ({ watch }, ctx) => {
				const row = await commit(watch, { stands: true }, ctx);
				if (row === undefined) return null;
				running.value.lives.get(watch)?.stands();
				void started.then((own) => publish(row, own));
				return null;
			},
			stop: async ({ watch }) => {
				await running.value.lives.get(watch)?.end("stopped");
				return null;
			},
			clear: async ({ watch }, ctx) => {
				await clear(watch, ctx);
				return null;
			},
		};

		/** `location`'s machine as reached from `session`, and its folder in the machine's spelling. */
		async function placed(
			session: WorkspaceId,
			{ machine, folder }: { readonly machine: MachineId; readonly folder: string },
			ctx: Ctx<PiRoamPrincipal>,
		): Promise<{ readonly host: MachineHost; readonly folder: Location["folder"] }> {
			const host = await reach(session, machine, ctx);
			if (host === undefined) throw invalid("args", `monitor: machine ${machine} can't be reached here`);
			if (host.platform === "windows") throw NOT_WINDOWS;
			const at = await placedFolder(host.env, folder, ctx);
			if (!at.ok) throw invalid("args", `monitor: the folder ${folder} can't be used: ${at.error.message}`);
			return { host, folder: at.value };
		}
	});
}

/** Pull request `text` as `owner/repo#12`: named in full, or found from the checkout in `folder`. */
async function pullRequest(
	host: MachineHost,
	text: string,
	folder: string,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<string> {
	const named = pullRequestOf(text);
	if (named !== undefined) return pullRequestText(named);
	const found = await findPullRequest(host, text, folder, ctx);
	const pr = found.kind === "ran" ? pullRequestOf(found.output) : undefined;
	if (pr === undefined)
		throw invalid(
			"args",
			`monitor: no pull request ${text} found from ${folder}${found.kind === "failed" ? ` (${found.why})` : ""}: name it owner/repo#number`,
		);
	return pullRequestText(pr);
}

/** What the first look sees, to compare the next with; refused when it fails or what it waits for is there already. */
async function firstLook(
	host: MachineHost,
	kind: "check" | "pr",
	command: string,
	folder: string,
	until: string,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<string> {
	const first = await look(host, kind, command, folder, ctx);
	if (first.kind === "failed")
		throw invalid("args", `monitor: the first check failed (${first.why}), so nothing is watched`);
	const seen = first.lines.join("\n");
	if (first.closed) throw invalid("args", `monitor: ${command} is merged or closed already:\n${seen}`);
	const there = first.lines.filter(filterOf("", until).ends);
	if (there.length > 0)
		throw invalid("args", `monitor: what you wait for is there already, so nothing is watched:\n${there.join("\n")}`);
	return seen;
}

/** The live place thing `watch` lives in; none while it is archived. */
async function placeOf(watch: WatchId, root: Ctx<PiRoamPrincipal>): Promise<WorkspaceId | undefined> {
	try {
		return (await root.get(ThingPlace, { thing: watch })).workspace.value;
	} catch (error) {
		if (isChordError(error, "forbidden")) return undefined;
		throw error;
	}
}

/** What lists show of `row`. */
function summaryOf({ kind, standing }: StoredWatch): WatchSummary {
	return { rank: standing === "running" ? 0 : 1, kind, standing };
}

/** A stored row as the store's readers get it. */
function rowOf(row: StoredWatch): WatchRow {
	const { watch, session, kind, command, folder, match, until, every } = row;
	const { startedAt, endsAt, standing, exitCode, wakes, wokeAt, restart, output } = row;
	return {
		...{ watch, session, kind, command, folder, match, until, every },
		...{ startedAt, endsAt, standing, exitCode, wakes, wokeAt, restart, output },
	};
}

function badPattern(pattern: string) {
	return invalid("args", `monitor: ${pattern} is no JavaScript regular expression`);
}

const TOO_MANY = invalid(
	"args",
	`monitor: this session runs ${RUNNING_MAX} watches already, the most it may: stop one first`,
	{ message: messages.message("tooMany", RUNNING_MAX) },
);

const NOT_KEPT = invalid("args", "monitor: this machine can't keep a program running (no pi-env daemon): use check");

const NOT_WINDOWS = invalid("args", "monitor: watches run on macOS and Linux machines, not on Windows");
