// One watch while it runs: what it gathered, what it tells the agent, and its end. What looks (a followed program's
// output, `follow.ts`; a check run again and again, `repeat.ts`) calls `news` and `end`; everything they lead to
// happens one after another, each first committed to the watch's row with its message (`outbox`), then sent, then taken
// out again. The message's request id is its number (`sent`), so one sent again after a restart reaches the agent once.

import { type Ctx, epochNow, epochOf, type PiRoamPrincipal, reportError, sleep } from "@earendil-works/pi-roam/v1";
import type { Standing, Told, WatchId, WatchSees } from "./contract.ts";
import { NOISY_WAKES, NOISY_WINDOW_MS, paced, TAIL_CHARS, TAIL_LINES } from "./limits.ts";
import { lastOf } from "./lines.ts";
import type { StoredWatch } from "./store.ts";
import { isTold, toldOf } from "./wake-text.ts";

/**
 * How a message went: sent, or why the watch has nobody to wake: its thing is gone, its session is archived or no longer
 * its own, or its subagent was archived (`unowned`: the main agent was told instead).
 */
export type Sent = "sent" | "gone" | "archived" | "moved" | "unowned";

/** What a running watch needs of the store. */
export type WatchDeps = {
	/** The attempt's context: aborted when the server stops or the plugin is loaded anew. */
	readonly ctx: Ctx<PiRoamPrincipal>;
	/** Changes watch `watch`'s row; none once it has none. */
	readonly commit: (watch: WatchId, change: Partial<StoredWatch>) => Promise<StoredWatch | undefined>;
	/** Sends `row`'s outbox to the agent it wakes. */
	readonly send: (row: StoredWatch) => Promise<Sent>;
	/** Kills `row`'s program and forgets its kept output; nothing for one without. */
	readonly closeProgram: (row: StoredWatch) => Promise<void>;
	/** What it sees changed (`sees`). */
	readonly saw: (live: LiveWatch) => void;
	/** The watch ended and said so: it is let go. */
	readonly ended: (watch: WatchId) => void;
};

/** What looks for a watch: `stop` lets go of it here (its program on the machine runs on). */
export type Source = { readonly stop: () => void };

/** How often a message is tried again, and the pauses between, before it waits for the watch's next one or a restart. */
const SEND_PAUSES_MS = [1_000, 5_000, 15_000, 60_000, 120_000];

/** A running watch (see the file's head). */
export class LiveWatch {
	row: StoredWatch;
	readonly #deps: WatchDeps;
	readonly #tail: string[] = [];
	#source: Source | undefined;
	#over = false;
	/** What happens to it, one after another. */
	#line: Promise<void>;
	#made: () => void = () => {};
	#lookedAt = epochOf(0);
	/** When it woke the agent lately. */
	#woke: number[] = [];

	constructor(row: StoredWatch, deps: WatchDeps) {
		this.row = row;
		this.#deps = deps;
		// Nothing is told before its thing stands.
		this.#line = row.stands
			? Promise.resolve()
			: new Promise((resolve) => {
					this.#made = resolve;
				});
	}

	/** Whether it ended or was let go: nothing it still sees counts. */
	get over(): boolean {
		return this.#over;
	}

	/** What it sees now: its newest output, and when it last looked. */
	get sees(): WatchSees {
		return { log: this.#log(), lookedAt: this.#lookedAt };
	}

	/** Its source, started once the watch is there to hear it; one that comes too late is stopped. */
	looksWith(source: Source): void {
		if (this.#over) source.stop();
		else this.#source = source;
	}

	/** Its thing stands: what it saw is told from now on. */
	stands(): void {
		this.row = { ...this.row, stands: true };
		this.#made();
	}

	/** Keeps `line` as its output. */
	keep(line: string): void {
		this.#tail.push(line);
		if (this.#tail.length > 2 * TAIL_LINES) this.#tail.splice(0, this.#tail.length - TAIL_LINES);
		this.#deps.saw(this);
	}

	/** It looked again just now; `lines` are all it sees. */
	looked(lines: readonly string[]): void {
		this.#tail.splice(0, this.#tail.length, ...lines);
		this.#lookedAt = epochNow();
		this.#deps.saw(this);
	}

	/** Changes its row with `change`, in its turn, telling nobody. */
	record(change: Partial<StoredWatch>): Promise<void> {
		return this.#next(async () => {
			await this.#commit(change);
		});
	}

	/** Keeps `kept`, the program just started for it; answers whether the watch ended meanwhile, so that it has to go. */
	async launched(kept: string): Promise<boolean> {
		let over = false;
		await this.#next(async () => {
			over = !(await this.#commit({ kept })) || this.row.standing !== "running";
		});
		return over;
	}

	/** Tells the agent `told` and changes its row with `change` in one commit; ends the watch when it tells too much. */
	news(told: Told, change: Partial<StoredWatch> = {}): Promise<void> {
		if (this.#over) return this.#line;
		const now = Date.now();
		this.#woke = [...this.#woke.filter((at) => at > now - paced(NOISY_WINDOW_MS)), now];
		if (this.#woke.length > NOISY_WAKES) return this.end("noisy", told.lines, change);
		return this.#next(() => this.#tell(told, change));
	}

	/** Ends it as `standing`, with the lines that show why, and tells the agent. Once: a later end does nothing. */
	end(
		standing: Standing,
		lines: readonly string[] = [],
		change: Partial<StoredWatch> = {},
		note?: Told["note"],
	): Promise<void> {
		if (!isTold(standing)) return this.#quit(standing);
		if (!this.#letGo()) return this.#line;
		return this.#next(async () => {
			const { exitCode = -1 } = change;
			await this.#tell(toldOf(lines, { standing, exitCode, note }), { ...change, standing });
			await this.#close();
		});
	}

	/** Ends it as `standing`, in its turn, without a word: nobody is there to hear it, or it was said already. */
	#quit(standing: Standing): Promise<void> {
		if (!this.#letGo()) return this.#line;
		return this.#next(async () => {
			await this.#commit({ standing, output: this.#log() });
			await this.#close();
		});
	}

	async #close(): Promise<void> {
		await this.#deps.closeProgram(this.row);
		this.#deps.ended(this.row.watch);
	}

	/** Lets it go here, its program and its row as they are: the server stops, or its thing is gone. */
	release(): void {
		this.#letGo();
	}

	/** Sends what its row still has to say (a restart came between). */
	resend(): Promise<void> {
		return this.#next(() => this.#deliver());
	}

	#letGo(): boolean {
		if (this.#over) return false;
		this.#over = true;
		this.#source?.stop();
		this.#source = undefined;
		return true;
	}

	#next(step: () => Promise<void>): Promise<void> {
		this.#line = this.#line.then(step).catch((error: unknown) => {
			if (this.#deps.ctx.abortSignal?.aborted !== true)
				reportError(`monitor: watch ${this.row.watch}`, error, this.#deps.ctx);
		});
		return this.#line;
	}

	async #commit(change: Partial<StoredWatch>): Promise<boolean> {
		const row = await this.#deps.commit(this.row.watch, change);
		if (row !== undefined) this.row = row;
		return row !== undefined;
	}

	async #tell(told: Told, change: Partial<StoredWatch>): Promise<void> {
		const { outbox, sent, wakes } = this.row;
		const kept = await this.#commit({
			...change,
			output: this.#log(),
			// What wasn't sent yet goes with it, as a new message.
			outbox: JSON.stringify([...untold(outbox), told]),
			sent: sent + 1,
			wakes: wakes + 1,
			wokeAt: epochNow(),
		});
		if (kept) await this.#deliver();
	}

	/** Sends its outbox, trying again a while; what stays unsent goes with the next message or at the next start. */
	async #deliver(): Promise<void> {
		if (this.row.outbox === "") return;
		for (const pause of [...SEND_PAUSES_MS, undefined]) {
			let sent: Sent;
			try {
				sent = await this.#deps.send(this.row);
			} catch (error) {
				if (pause === undefined || this.#deps.ctx.abortSignal?.aborted === true) throw error;
				await sleep(paced(pause), this.#deps.ctx);
				continue;
			}
			if (sent === "gone") return;
			await this.#commit({ outbox: "" });
			if (sent !== "sent") void this.#quit(sent);
			return;
		}
	}

	/** Its newest output, as far as it is kept. */
	#log(): string {
		return this.#tail.length === 0 ? this.row.output : lastOf(this.#tail, TAIL_LINES, TAIL_CHARS).lines.join("\n");
	}
}

/** What a row's outbox (`""`: nothing) still has to tell. */
export function untold(outbox: string): Told[] {
	// Cast: written by `#tell` alone.
	return outbox === "" ? [] : (JSON.parse(outbox) as Told[]);
}
