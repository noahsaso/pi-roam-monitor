// A GitHub pull request as lines, so a change to it is a new line: its state, head commit, review decision, a merge
// conflict, its checks once they failed or all ended, and its newest comments and reviews. Read with the machine's own
// `gh` (one GraphQL request, one point of the account's 5,000 an hour).

/** A pull request: its repository and number. */
export type PullRequest = { readonly owner: string; readonly repo: string; readonly number: number };

/** The pull request `text` names in full (`owner/repo#12` or its address); none for another text. */
export function pullRequestOf(text: string): PullRequest | undefined {
	const found =
		/^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(text.trim()) ??
		/^https?:\/\/[^/]+\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/.exec(text.trim());
	if (found === null) return undefined;
	return { owner: found[1]!, repo: found[2]!, number: Number(found[3]) };
}

/** `pr` as people write it. */
export function pullRequestText({ owner, repo, number }: PullRequest): string {
	return `${owner}/${repo}#${number}`;
}

const QUERY = `query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$number){
title state isDraft headRefOid mergeable reviewDecision
comments(last:30){nodes{author{login} url bodyText}}
reviews(last:30){nodes{author{login} state url bodyText}}
reviewThreads(last:50){nodes{path comments(last:10){nodes{author{login} url bodyText}}}}
commits(last:1){nodes{commit{statusCheckRollup{state contexts(last:100){nodes{__typename
... on CheckRun{name status conclusion detailsUrl}
... on StatusContext{context state targetUrl}}}}}}}
}}}`;

/** The command that reads `pr`, an argument list no shell parses. */
export function readCommand({ owner, repo, number }: PullRequest): readonly string[] {
	const fields = ["-f", `owner=${owner}`, "-f", `repo=${repo}`, "-F", `number=${number}`];
	return ["gh", "api", "graphql", "-f", `query=${QUERY.replaceAll("\n", " ")}`, ...fields];
}

/** The command that finds the address of pull request `text`, a number or a branch, from a checkout's folder. */
export function findCommand(text: string): readonly string[] {
	return ["gh", "pr", "view", text.trim().replace(/^#/, ""), "--json", "url", "--jq", ".url"];
}

type Author = { readonly login: string } | null;
type Said = { readonly author: Author; readonly url: string; readonly bodyText: string };
type Nodes<T> = { readonly nodes: readonly T[] };

type CheckRun = {
	readonly __typename: "CheckRun";
	readonly name: string;
	readonly status: string;
	readonly conclusion: string | null;
	readonly detailsUrl: string | null;
};
type StatusContext = {
	readonly __typename: "StatusContext";
	readonly context: string;
	readonly state: string;
	readonly targetUrl: string | null;
};

/** What GitHub answers `QUERY` (its schema's; read as it says). */
type Answer = {
	readonly data?: {
		readonly repository: {
			readonly pullRequest: {
				readonly title: string;
				readonly state: "OPEN" | "CLOSED" | "MERGED";
				readonly isDraft: boolean;
				readonly headRefOid: string;
				readonly mergeable: string;
				readonly reviewDecision: string | null;
				readonly comments: Nodes<Said>;
				readonly reviews: Nodes<Said & { readonly state: string }>;
				readonly reviewThreads: Nodes<{ readonly path: string; readonly comments: Nodes<Said> }>;
				readonly commits: Nodes<{
					readonly commit: {
						readonly statusCheckRollup: {
							readonly state: string;
							readonly contexts: Nodes<CheckRun | StatusContext>;
						} | null;
					};
				}>;
			} | null;
		} | null;
	};
};

/** The pull request in `json`, `readCommand`'s output: its lines, and whether it was merged or closed. */
export function pullRequestLines(json: string): { readonly lines: readonly string[]; readonly closed: boolean } {
	// Cast: another program's answer, of the shape its query asks for.
	const pr = (JSON.parse(json) as Answer).data?.repository?.pullRequest;
	if (pr === undefined || pr === null) throw new Error("GitHub knows no such pull request");
	const head = pr.headRefOid.slice(0, 7);
	const lines = [
		`title: ${short(pr.title)}`,
		`state: ${pr.state.toLowerCase()}${pr.isDraft ? " (draft)" : ""}`,
		`head commit: ${head}`,
	];
	if (pr.reviewDecision !== null) lines.push(`review decision: ${words(pr.reviewDecision)}`);
	// UNKNOWN comes and goes while GitHub works it out: only a conflict is said.
	if (pr.mergeable === "CONFLICTING") lines.push(`merge conflict at ${head}`);
	lines.push(...checkLines(pr.commits.nodes[0]?.commit.statusCheckRollup ?? null, head));
	for (const said of pr.comments.nodes) lines.push(`comment by ${by(said)}`);
	// A review that only carries comments on lines says nothing itself: those are below.
	for (const said of pr.reviews.nodes)
		if (said.state !== "COMMENTED" || said.bodyText !== "")
			lines.push(`review (${words(said.state)}) by ${by(said)}`);
	for (const { path, comments } of pr.reviewThreads.nodes)
		for (const said of comments.nodes) lines.push(`comment on ${path} by ${by(said)}`);
	return { lines, closed: pr.state !== "OPEN" };
}

const FAILED = new Set(["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"]);
const WAITING = new Set(["PENDING", "EXPECTED"]);

/** The checks at commit `head`: each that failed as soon as it did, and how they went once none runs any more. */
function checkLines(
	rollup: { readonly state: string; readonly contexts: Nodes<CheckRun | StatusContext> } | null,
	head: string,
): readonly string[] {
	if (rollup === null) return [];
	const checks = rollup.contexts.nodes.map((check) =>
		check.__typename === "CheckRun"
			? {
					name: check.name,
					url: check.detailsUrl,
					waiting: check.status !== "COMPLETED",
					failed: FAILED.has(check.conclusion ?? ""),
				}
			: {
					name: check.context,
					url: check.targetUrl,
					waiting: WAITING.has(check.state),
					failed: FAILED.has(check.state),
				},
	);
	const lines = checks
		.filter(({ failed }) => failed)
		.map(({ name, url }) => `check failed at ${head}: ${name}${url === null ? "" : ` ${url}`}`);
	if (checks.some(({ waiting }) => waiting) || WAITING.has(rollup.state)) return lines;
	return [...lines, `all checks ended at ${head}: ${FAILED.has(rollup.state) ? "failed" : "passed"}`];
}

/** Who said it, where, and the start of what. */
function by({ author, url, bodyText }: Said): string {
	const text = short(bodyText);
	return `@${author?.login ?? "ghost"} ${url}${text === "" ? "" : `: ${text}`}`;
}

/** `text` on one line, its first 300 characters. */
function short(text: string): string {
	const line = text.replace(/\s+/g, " ").trim();
	return line.length <= 300 ? line : `${line.slice(0, 300)}…`;
}

/** GitHub's `CHANGES_REQUESTED` as words. */
function words(state: string): string {
	return state.toLowerCase().replaceAll("_", " ");
}
