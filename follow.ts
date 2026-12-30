// Following a command: it runs on its machine in a kept terminal (pi-env's), so it outlives a dropped connection, a
// plugin apply and a restart of the server, and its output is there to read again from any offset. Its lines go through
// the watch's filter; those that count are gathered for a moment and told together. After a restart the kept output is
// read again from its start: lines told before (`told`, an offset) fill the output to read, no more.

import { type Ctx, type PiRoamPrincipal, sleep } from "@earendil-works/pi-roam/v1";
import type { KeptTerminals, MachineHost } from "@earendil-works/pi-roam/v1/server/environments";
import type { Told, WatchId } from "./contract.ts";
import { GATHER_MS, PASSED_BYTES, paced, RERUN_PAUSES_MS, STEADY_MS, WAKE_GAP_MS, WAKE_LINES } from "./limits.ts";
import { type Filter, filterOf, type Line, LineReader } from "./lines.ts";
import type { LiveWatch, Source } from "./live-watch.ts";
import { QUIET_ENV } from "./probe.ts";
import { toldOf } from "./wake-text.ts";

/** An open terminal, as `KeptTerminals` answers it. */
type Terminal = Awaited<ReturnType<KeptTerminals["open"]>>;

/** Runs the command with nothing to read, its output still a terminal's: programs then write each line at once. */
const BOOT = 'exec </dev/null; eval "$PI_WATCH_COMMAND"';

/** Wide, so programs that fit their lines to the terminal cut none. */
const SIZE = { cols: 500, rows: 50 };

/** The pauses before attaching again to a machine that can't be reached. */
const ATTACH_PAUSES_MS = [1_000, 2_000, 5_000, 15_000, 30_000];

/** Where a followed program runs: how to reach its machine now, and the scope its kept terminals are in. */
export type FollowAt = {
	readonly reach: () => Promise<MachineHost | undefined>;
	readonly scope: string;
	readonly ctx: Ctx<PiRoamPrincipal>;
	/** The kept terminals it is attached through, for a close once its session is gone. */
	readonly through: (terminals: KeptTerminals) => void;
};

/** The tag a watch's kept terminal carries: finds one whose id a stop kept from being written. */
export function tagOf(watch: WatchId): { readonly watch: WatchId } {
	return { watch };
}

/** Starts `live`'s command through `terminals`, attached; answers its kept terminal's id. */
export async function startFollowing(live: LiveWatch, terminals: KeptTerminals, at: FollowAt): Promise<string> {
	const follower = new Follower(live, at);
	const terminal = await follower.launch(terminals);
	live.looksWith(follower);
	follower.follow(terminal);
	// Every kept terminal has its id.
	return terminal.kept!;
}

/** Follows `live`'s program again after a restart. */
export function followAgain(live: LiveWatch, at: FollowAt): void {
	const follower = new Follower(live, at);
	live.looksWith(follower);
	void follower.attach(0);
}

/** An exit code above this says a signal ended the program (128 and the signal's number), not the program itself. */
const SIGNALLED = 128;

/** A watch's program followed: its output read, its end told; lost, started again where it may be. */
class Follower implements Source {
	readonly #live: LiveWatch;
	readonly #at: FollowAt;
	readonly #filter: Filter;
	#reader = new LineReader();
	/** The offset up to which lines were told or passed over. */
	#told: number;
	/** The end of the last line read. */
	#read = 0;
	#gathered: string[] = [];
	#left = 0;
	#note: Told["note"];
	#timer: ReturnType<typeof setTimeout> | undefined;
	#toldAt = 0;
	#terminal: Terminal | undefined;
	#stopped = false;
	/** Which start of the program is followed: output of an earlier one counts no more. */
	#start = 0;
	/** When the program was started here (0: before this follower), and its losses in a row soon after a start. */
	#startedAt = 0;
	#losses = 0;

	constructor(live: LiveWatch, at: FollowAt) {
		this.#live = live;
		this.#at = at;
		this.#told = live.row.told;
		this.#filter = filterOf(live.row.match, live.row.until);
	}

	stop(): void {
		this.#stopped = true;
		clearTimeout(this.#timer);
		this.#terminal?.detach();
		this.#terminal = undefined;
	}

	/** Starts the program anew through `terminals`, its output read from its beginning. */
	async launch(terminals: KeptTerminals): Promise<Terminal> {
		this.#reader = new LineReader();
		this.#told = 0;
		this.#read = 0;
		this.#startedAt = Date.now();
		this.#start++;
		const { watch, folder, command } = this.#live.row;
		const terminal = await terminals.open({
			cwd: folder,
			argv: ["bash", "-c", BOOT],
			env: { ...QUIET_ENV, TERM: "dumb", PI_WATCH_COMMAND: command },
			...SIZE,
			keep: { scope: this.#at.scope, tag: tagOf(watch) },
			onData: this.#data(),
		});
		this.#at.through(terminals);
		return terminal;
	}

	/** Follows `terminal` until its program ends, its machine loses it, or the connection drops. */
	follow(terminal: Terminal): void {
		if (this.#stopped) {
			terminal.detach();
			return;
		}
		this.#terminal = terminal;
		terminal.exited.then(
			(exitCode) => {
				if (this.#stopped) return;
				for (const line of this.#reader.rest()) this.#line(line);
				// The last line may have been the one waited for.
				if (this.#stopped) return;
				// A machine that shuts down ends its programs with a signal before it is gone.
				if (this.#live.row.restart && exitCode > SIGNALLED) this.#lost();
				else void this.#live.end("exited", this.#take(), { exitCode, told: this.#read }, this.#note);
			},
			(error: unknown) => {
				if (this.#stopped) return;
				this.#terminal = undefined;
				if (codeOf(error) === "ECONNRESET") this.#lost();
				else void this.attach(this.#reader.next);
			},
		);
	}

	/** Attaches to the program from output offset `from`, trying until its machine answers. */
	attach(from: number): Promise<void> {
		return this.#reached(async (terminals) => {
			const id = this.#live.row.kept || (await this.#adopted(terminals));
			if (id === undefined) return this.#lost();
			let terminal: Terminal;
			try {
				terminal = await terminals.attach({ scope: this.#at.scope, id, from, onData: this.#data() });
			} catch (error) {
				if (codeOf(error) === "ENOENT") return this.#lost();
				throw error;
			}
			this.#at.through(terminals);
			// What it printed after what was told and before the first byte still kept, nobody saw.
			if ((terminal.attached?.from ?? 0) > Math.max(from, this.#told)) this.#noted("missed");
			this.follow(terminal);
		});
	}

	/** Does `act` with the machine's kept terminals, trying again until it answers; gives up once stopped. */
	async #reached(act: (terminals: KeptTerminals) => Promise<void>): Promise<void> {
		for (let tries = 0; !this.#stopped; tries++) {
			try {
				const terminals = (await this.#at.reach())?.terminals;
				if (terminals === undefined) throw new Error("the machine can't be reached");
				return await act(terminals);
			} catch {
				if (this.#at.ctx.abortSignal?.aborted === true) return;
				const pause = ATTACH_PAUSES_MS[Math.min(tries, ATTACH_PAUSES_MS.length - 1)]!;
				// An abort ends the wait; the loop's next look sees it.
				await sleep(paced(pause), this.#at.ctx).catch(() => {});
			}
		}
	}

	/** The kept terminal started for the watch whose id was never written; written now. */
	async #adopted(terminals: KeptTerminals): Promise<string | undefined> {
		const { watch } = this.#live.row;
		const kept = (await terminals.list(this.#at.scope)).find(
			({ tag }) => typeof tag === "object" && tag !== null && "watch" in tag && tag.watch === watch,
		)?.id;
		if (kept !== undefined) await this.#live.record({ kept });
		return kept;
	}

	/** The program is gone without an exit of its own: started again where it may be, unless it keeps getting lost. */
	#lost(): void {
		if (this.#stopped) return;
		this.#terminal = undefined;
		if (!this.#live.row.restart) {
			void this.#live.end("lost", this.#take(), { told: this.#read }, this.#note);
			return;
		}
		// One that ran a while, or was started before this follower, is no program that can't start.
		this.#losses = Date.now() - this.#startedAt < paced(STEADY_MS) ? this.#losses + 1 : 0;
		const pause = RERUN_PAUSES_MS[Math.max(this.#losses - 1, 0)];
		if (pause === undefined) {
			void this.#live.end("lost", this.#take(), { told: this.#read }, "gaveUp");
			return;
		}
		clearTimeout(this.#timer);
		this.#timer = setTimeout(() => {
			this.#timer = undefined;
			void this.#reached((terminals) => this.#again(terminals));
		}, paced(pause));
	}

	/** Starts the lost program again through `terminals`, and says so. */
	async #again(terminals: KeptTerminals): Promise<void> {
		const { scope } = this.#at;
		const close = (kept: string) =>
			terminals.close(scope, kept).catch((error: unknown) => {
				if (codeOf(error) !== "ENOENT") throw error;
			});
		const { kept: before } = this.#live.row;
		if (before !== "") await close(before);
		// Stopped before its new id is written, the next start of the server finds the program by its tag.
		await this.#live.record({ kept: "", told: 0 });
		if (this.#stopped) return;
		let terminal: Terminal;
		try {
			terminal = await this.launch(terminals);
		} catch {
			// It can't start (its folder is not there yet): one more loss, soon after a start.
			return this.#lost();
		}
		const kept = terminal.kept!;
		if (await this.#live.launched(kept)) {
			terminal.detach();
			return close(kept);
		}
		this.#noted("restarted");
		this.follow(terminal);
	}

	/** Reads the output of the program's current start; a later start leaves it unread. */
	#data(): (bytes: Uint8Array, offset: number) => void {
		const start = this.#start;
		return (bytes, offset) => {
			if (start === this.#start) for (const line of this.#reader.push(bytes, offset)) this.#line(line);
		};
	}

	/** Something else to tell, with the lines that come meanwhile. */
	#noted(note: NonNullable<Told["note"]>): void {
		this.#note = note;
		this.#soon();
	}

	#line({ text, end }: Line): void {
		if (this.#stopped) return;
		this.#live.keep(text);
		this.#read = end;
		if (end <= this.#told) return;
		if (this.#filter.ends(text)) {
			this.#gather(text);
			void this.#live.end("until", this.#take(), { told: end }, this.#note);
			return;
		}
		if (!this.#filter.wakes(text)) {
			// Nothing to tell for long: how far it read is kept, so a restart neither reads nor misses it.
			if (this.#timer === undefined && end - this.#told > PASSED_BYTES) {
				this.#told = end;
				void this.#live.record({ told: end });
			}
			return;
		}
		this.#gather(text);
		this.#soon();
	}

	/** Tells what is gathered in a moment: the first to come starts the wait, what follows meanwhile goes with it. */
	#soon(): void {
		this.#timer ??= setTimeout(
			() => this.#tell(),
			Math.max(paced(GATHER_MS), this.#toldAt + paced(WAKE_GAP_MS) - Date.now()),
		);
	}

	#gather(text: string): void {
		this.#gathered.push(text);
		// More than a message shows: the newest are kept, the others counted.
		if (this.#gathered.length > 2 * WAKE_LINES) this.#left += this.#gathered.splice(0, WAKE_LINES).length;
	}

	#take(): readonly string[] {
		const lines = this.#gathered;
		this.#gathered = [];
		return lines;
	}

	#tell(): void {
		this.#timer = undefined;
		this.#toldAt = Date.now();
		this.#told = this.#read;
		const left = this.#left;
		this.#left = 0;
		const note = this.#note;
		this.#note = undefined;
		void this.#live.news(toldOf(this.#take(), { left, note }), { told: this.#read });
	}
}

/** The code of a machine's failure (another process's answer). */
export function codeOf(error: unknown): string | undefined {
	if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
	return typeof error.code === "string" ? error.code : undefined;
}
