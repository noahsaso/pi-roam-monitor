// Output as lines, pure: bytes cut into plain lines at their offsets, the patterns' rules, what changed, the last part.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { changesOf, filterOf, LineReader, lastOf, patternOf, plainLine } from "../lines.ts";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("the line reader", () => {
	it("joins a line, and a character, split over chunks, and says where each line ends", () => {
		const reader = new LineReader();
		const all = bytes("héllo\r\nsecond\nrest");
		assert.deepEqual(reader.push(all.subarray(0, 2), 0), []);
		assert.deepEqual(reader.push(all.subarray(2), 2), [
			{ text: "héllo", end: 8 },
			{ text: "second", end: 15 },
		]);
		assert.deepEqual(reader.rest(), [{ text: "rest", end: 19 }]);
		assert.deepEqual(reader.rest(), []);
	});

	it("drops the line begun before a gap in the output", () => {
		const reader = new LineReader();
		reader.push(bytes("half"), 0);
		assert.deepEqual(reader.push(bytes("new\n"), 100), [{ text: "new", end: 104 }]);
	});
});

it("leaves a line as a terminal shows it: no colours, titles or overwritten progress", () => {
	assert.equal(plainLine("\u001b]0;title\u0007\u001b[31mred\u001b[0m\ttab  "), "red\ttab");
	assert.equal(plainLine("10%\r55%\r100%\r"), "100%");
});

describe("a watch's patterns", () => {
	it("wake on every line without one, on the matching ones with match", () => {
		assert.equal(filterOf("", "").wakes("anything"), true);
		assert.equal(filterOf("", "").wakes(""), false);
		assert.deepEqual(["an error", "Fine"].map(filterOf("(?i)ERROR", "").wakes), [true, false]);
	});

	it("wake on nothing but the end with until alone, on both with match", () => {
		assert.equal(filterOf("", "done").wakes("done"), false);
		assert.equal(filterOf("", "done").ends("done"), true);
		assert.equal(filterOf("step", "done").wakes("step 1"), true);
	});

	it("are refused when they are no regular expression", () => {
		assert.equal(patternOf("(").kind, "bad");
	});
});

it("tells the lines only one of two outputs has, counting repeated ones", () => {
	assert.deepEqual(changesOf(["a", "b", "b"], ["b", "c", "a"]), { removed: ["b"], added: ["c"] });
	assert.deepEqual(changesOf(["a", "b"], ["b", "a"]), { removed: [], added: [] });
});

it("keeps the last lines within both bounds, and always one", () => {
	assert.deepEqual(lastOf(["a", "b", "c"], 2, 100), { lines: ["b", "c"], left: 1 });
	assert.deepEqual(lastOf(["aaaa", "bbbb"], 9, 6), { lines: ["bbbb"], left: 1 });
	assert.deepEqual(lastOf(["long line"], 9, 2), { lines: ["long line"], left: 0 });
});
