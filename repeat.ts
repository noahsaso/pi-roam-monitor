// Looking again and again: a check's command run, or a pull request read, every so many seconds, each look compared
// with the last one kept in the watch's row (so a change while the server was down is seen at the next start). Only a
// change that counts wakes the agent. Looks never overlap; ones that fail come less often, and the agent hears of them
// once.

import type { Ctx, PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import type { MachineHost } from "@earendil-works/pi-roam/v1/server/environments";
import { BACKOFF_MAX_MS, FAILURES_TOLD, paced } from "./limits.ts";
import { changesOf, filterOf } from "./lines.ts";
import type { LiveWatch, Source } from "./live-watch.ts";
import { type Look, look } from "./probe.ts";
import { toldOf } from "./wake-text.ts";

/** Where looks run: how to reach the machine now (none: it can't be). */
export type RepeatAt = {
	readonly reach: () => Promise<MachineHost | undefined>;
	readonly ctx: Ctx<PiRoamPrincipal>;
};

/** Looks again for `live` from now on, the first time after `first` ms (left out: after one pause). */
export function repeat(live: LiveWatch, at: RepeatAt, first?: number): void {
	const { kind, every, match, until } = live.row;
	const pause = paced(every * 1_000);
	const filter = filterOf(match, until);
	let timer: ReturnType<typeof setTimeout> | undefined;
	let stopped = false;
	let failures = 0;
	let last = live.row.seen === "" ? [] : live.row.seen.split("\n");

	const next = (delay: number) => {
		if (!stopped) timer = setTimeout(() => void round(), delay);
	};

	const round = async (): Promise<void> => {
		const seen = await looked();
		// Stopped, or the server stopping, while it looked.
		if (stopped || at.ctx.abortSignal?.aborted === true) return;
		if (seen.kind === "failed") {
			failures++;
			if (failures === FAILURES_TOLD) await live.news(toldOf([], { failing: seen.why }));
			next(Math.min(pause * 2 ** Math.min(failures, 10), Math.max(pause, paced(BACKOFF_MAX_MS))));
			return;
		}
		failures = 0;
		live.looked(seen.lines);
		const { removed, added } = changesOf(last, seen.lines);
		if (removed.length + added.length > 0) {
			last = [...seen.lines];
			await changed(removed, added, seen.closed);
		}
		next(pause);
	};

	/** What changed between two looks: told where it counts, kept in any case. */
	const changed = (removed: readonly string[], added: readonly string[], closed: boolean): Promise<void> => {
		const change = { seen: last.join("\n") };
		if (closed) return live.end("closed", added, change);
		const ending = added.filter(filter.ends);
		// The lines that changed show why, whatever else did.
		if (ending.length > 0) return live.end("until", ending, change);
		const news =
			kind === "pr"
				? // A line gone is a fact replaced or an old comment out of the window: the new one says it.
					added.filter(filter.wakes)
				: [
						...removed.filter(filter.wakes).map((line) => `- ${line}`),
						...added.filter(filter.wakes).map((line) => `+ ${line}`),
					];
		if (news.length === 0) return live.record(change);
		return live.news(toldOf(news), change);
	};

	const looked = async (): Promise<Look> => {
		try {
			const host = await at.reach();
			if (host === undefined) return { kind: "failed", why: "its machine can't be reached" };
			// Cast: only checks and pull requests are looked at again and again.
			return await look(host, kind as "check" | "pr", live.row.command, live.row.folder, at.ctx);
		} catch (error) {
			return { kind: "failed", why: error instanceof Error ? error.message : String(error) };
		}
	};

	const source: Source = {
		stop: () => {
			stopped = true;
			clearTimeout(timer);
		},
	};
	live.looksWith(source);
	next(first ?? pause);
}
