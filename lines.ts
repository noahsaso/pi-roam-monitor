// Output as lines: a terminal's bytes cut into plain lines with the offset each ends at, the patterns that pick lines,
// what changed between two outputs, and the last part of a long text.

import { PATTERN_MAX } from "./limits.ts";

/** The longest line kept; the rest of a longer one is cut. */
const LINE_MAX = 2_000;

/** A line that never ends is taken as one at this many bytes. */
const UNENDED_MAX = 64 * 1024;

/** A line of output, and the offset just after it. */
export type Line = { readonly text: string; readonly end: number };

const ESC = "\\u001b";
const BEL = "\\u0007";

/** Escape sequences: CSI, OSC (ended by BEL or ST), and the short ones. */
const ESCAPES = new RegExp(
	`${ESC}\\[[0-?]*[ -/]*[@-~]|${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)?|${ESC}[ -/]*[0-~]`,
	"g",
);

/** Control characters but the tab. */
const CONTROLS = /[\p{Cc}--\t]/gv;

/** `raw` as a terminal would leave the line: no escape sequences, and only what follows its last carriage return. */
export function plainLine(raw: string): string {
	const text = raw.replace(ESCAPES, "").replace(/\r+$/, "");
	return text
		.slice(text.lastIndexOf("\r") + 1)
		.replace(CONTROLS, "")
		.trimEnd()
		.slice(0, LINE_MAX);
}

/** Cuts a stream of bytes, each chunk with its offset, into lines; a line's bytes may come in several chunks. */
export class LineReader {
	#held: Buffer = Buffer.alloc(0);
	#next = 0;

	/** The offset after the last byte read. */
	get next(): number {
		return this.#next;
	}

	/** The lines that `bytes`, starting at `offset`, complete. */
	push(bytes: Uint8Array, offset: number): readonly Line[] {
		// A gap (output the machine no longer keeps): the line begun before it can't be completed.
		if (offset !== this.#next) this.#held = Buffer.alloc(0);
		this.#next = offset + bytes.length;
		const all = Buffer.concat([this.#held, bytes]);
		const base = this.#next - all.length;
		const lines: Line[] = [];
		let from = 0;
		for (let at = all.indexOf(10); at !== -1; at = all.indexOf(10, from)) {
			lines.push({ text: plainLine(all.toString("utf8", from, at)), end: base + at + 1 });
			from = at + 1;
		}
		this.#held = Buffer.from(all.subarray(from));
		if (this.#held.length > UNENDED_MAX) lines.push(...this.rest());
		return lines;
	}

	/** The line begun and not ended, as the output's last one; none when nothing is held. */
	rest(): readonly Line[] {
		if (this.#held.length === 0) return [];
		const text = plainLine(this.#held.toString("utf8"));
		this.#held = Buffer.alloc(0);
		return [{ text, end: this.#next }];
	}
}

/** Pattern `source` as a regular expression, or why it is none. A leading `(?i)` ignores case. */
export function patternOf(source: string): { readonly kind: "ok"; readonly test: RegExp } | { readonly kind: "bad" } {
	const ignore = source.startsWith("(?i)");
	try {
		return { kind: "ok", test: new RegExp(ignore ? source.slice(4) : source, ignore ? "i" : "") };
	} catch {
		return { kind: "bad" };
	}
}

/** What a watch's patterns say of its lines: which wake the agent, and which end it. */
export type Filter = {
	readonly wakes: (line: string) => boolean;
	readonly ends: (line: string) => boolean;
};

/**
 * The filter of patterns `match` and `until` (`""`: none; both checked before): with `match` the matching lines wake;
 * without it every line does, unless `until` is given, which then alone does.
 */
export function filterOf(match: string, until: string): Filter {
	const matching = match === "" ? undefined : compiled(match);
	const ending = until === "" ? undefined : compiled(until);
	return {
		wakes: (line) => (matching === undefined ? ending === undefined && line !== "" : matching.test(line)),
		ends: (line) => ending?.test(line) === true,
	};
}

function compiled(source: string): RegExp {
	const pattern = patternOf(source.slice(0, PATTERN_MAX));
	if (pattern.kind === "bad") throw new Error(`monitor: ${source} is no regular expression`);
	return pattern.test;
}

/** What changed from `before` to `after`, each a list of lines: those only in one, however often each is there. */
export function changesOf(
	before: readonly string[],
	after: readonly string[],
): { readonly removed: readonly string[]; readonly added: readonly string[] } {
	return { removed: without(before, after), added: without(after, before) };
}

/** The lines of `lines` beyond those `others` has, in order. */
function without(lines: readonly string[], others: readonly string[]): readonly string[] {
	const left = new Map<string, number>();
	for (const line of others) left.set(line, (left.get(line) ?? 0) + 1);
	return lines.filter((line) => {
		const count = left.get(line) ?? 0;
		if (count > 0) left.set(line, count - 1);
		return count === 0;
	});
}

/** `text`'s plain lines, the empty ones at its end left out. */
export function linesOf(text: string): readonly string[] {
	return text.split("\n").map(plainLine).join("\n").trimEnd().split("\n");
}

/** The last of `lines`, at most `most` of them and `chars` characters, and how many before them were left out. */
export function lastOf(
	lines: readonly string[],
	most: number,
	chars: number,
): { readonly lines: readonly string[]; readonly left: number } {
	let from = lines.length;
	let size = 0;
	while (from > 0 && lines.length - from < most) {
		size += lines[from - 1]!.length + 1;
		// The last line is always kept: it is at most `LINE_MAX` long.
		if (size > chars && from < lines.length) break;
		from--;
	}
	return { lines: lines.slice(from), left: from };
}
