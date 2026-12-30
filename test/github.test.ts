// A pull request as lines, pure: what names one, and which changes on GitHub are a new line (so they wake the agent) and
// which are not (checks still running, a merge state GitHub is working out).

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pullRequestLines, pullRequestOf } from "../github.ts";
import { changesOf } from "../lines.ts";

it("knows a pull request by its short name or its address, nothing else", () => {
	const twelve = { owner: "acme", repo: "app.js", number: 12 };
	assert.deepEqual(pullRequestOf("acme/app.js#12"), twelve);
	assert.deepEqual(pullRequestOf("https://github.com/acme/app.js/pull/12/files#diff"), twelve);
	for (const text of ["12", "#12", "acme/app.js", "acme/app.js#12; rm -rf /"])
		assert.equal(pullRequestOf(text), undefined);
});

const OPEN = {
	title: "Add it",
	state: "OPEN",
	isDraft: false,
	headRefOid: "abcdef1234567890",
	mergeable: "UNKNOWN",
	reviewDecision: null,
	comments: { nodes: [] as object[] },
	reviews: { nodes: [] as object[] },
	reviewThreads: { nodes: [] as object[] },
	commits: { nodes: [{ commit: { statusCheckRollup: null as object | null } }] },
};

const read = (change: Partial<typeof OPEN>) =>
	pullRequestLines(JSON.stringify({ data: { repository: { pullRequest: { ...OPEN, ...change } } } }));

/** The lines `change` adds to the open pull request. */
const added = (change: Partial<typeof OPEN>) => changesOf(read({}).lines, read(change).lines).added;

const run = (name: string, status: string, conclusion: string | null) => ({
	__typename: "CheckRun",
	name,
	status,
	conclusion,
	detailsUrl: `https://ci/${name}`,
});
const checks = (state: string, ...nodes: object[]) => ({
	commits: { nodes: [{ commit: { statusCheckRollup: { state, contexts: { nodes } } } }] },
});

describe("a pull request's news", () => {
	it("are a failed check at once, and the checks' end; not their start", () => {
		assert.deepEqual(added(checks("PENDING", run("lint", "IN_PROGRESS", null))), []);
		assert.deepEqual(added(checks("FAILURE", run("lint", "COMPLETED", "FAILURE"), run("test", "QUEUED", null))), [
			"check failed at abcdef1: lint https://ci/lint",
		]);
		assert.deepEqual(added(checks("SUCCESS", run("lint", "COMPLETED", "SUCCESS"))), [
			"all checks ended at abcdef1: passed",
		]);
	});

	it("are comments, reviews and comments on lines, by whom and where", () => {
		const said = { author: { login: "ann" }, url: "https://gh/1", bodyText: "Please\n  fix" };
		assert.deepEqual(added({ comments: { nodes: [said] } }), ["comment by @ann https://gh/1: Please fix"]);
		assert.deepEqual(added({ reviews: { nodes: [{ ...said, state: "CHANGES_REQUESTED" }] } }), [
			"review (changes requested) by @ann https://gh/1: Please fix",
		]);
		// The empty review around comments on lines says nothing: they do.
		assert.deepEqual(
			added({
				reviews: { nodes: [{ ...said, state: "COMMENTED", bodyText: "" }] },
				reviewThreads: { nodes: [{ path: "a.ts", comments: { nodes: [{ ...said, author: null }] } }] },
			}),
			["comment on a.ts by @ghost https://gh/1: Please fix"],
		);
	});

	it("are a conflict, not a merge state GitHub is working out", () => {
		assert.deepEqual(added({ mergeable: "MERGEABLE" }), []);
		assert.deepEqual(added({ mergeable: "CONFLICTING" }), ["merge conflict at abcdef1"]);
	});

	it("end with its merge", () => {
		assert.equal(read({}).closed, false);
		assert.equal(read({ state: "MERGED" }).closed, true);
	});
});

it("says so when GitHub knows no such pull request", () => {
	assert.throws(() => pullRequestLines('{"data":{"repository":{"pullRequest":null}}}'), /no such pull request/);
});
