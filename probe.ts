// One look of a watch that looks again and again: its command run on its machine, or its pull request read there, and
// what came out as lines.

import type { Context } from "@earendil-works/pi-roam/v1";
import type { MachineHost } from "@earendil-works/pi-roam/v1/server/environments";
import type { WatchKindName } from "./contract.ts";
import { findCommand, pullRequestLines, pullRequestOf, readCommand } from "./github.ts";
import { CHECK_OUTPUT_MAX, CHECK_TIMEOUT_S } from "./limits.ts";
import { linesOf } from "./lines.ts";

/** What a look found: its lines (`closed`: a pull request merged or closed), or why it failed. */
export type Look =
	| { readonly kind: "seen"; readonly lines: readonly string[]; readonly closed: boolean }
	| { readonly kind: "failed"; readonly why: string };

/** No prompts, pagers or colours: nobody is there to see them. */
export const QUIET_ENV: Readonly<Record<string, string>> = {
	NO_COLOR: "1",
	PAGER: "cat",
	GIT_PAGER: "cat",
	GH_PAGER: "cat",
	GH_PROMPT_DISABLED: "1",
	GIT_TERMINAL_PROMPT: "0",
};

/** Looks once at what a watch of `kind` watches with `command`, in `folder` on `host`. */
export async function look(
	{ env }: Pick<MachineHost, "env">,
	kind: Exclude<WatchKindName, "follow">,
	command: string,
	folder: string,
	context: Context,
): Promise<Look> {
	if (kind === "check") {
		const ran = await run(env, command, folder, context);
		return ran.kind === "failed" ? ran : { kind: "seen", lines: linesOf(ran.output), closed: false };
	}
	const pr = pullRequestOf(command);
	if (pr === undefined) return { kind: "failed", why: `${command} names no pull request` };
	const ran = await run(env, readCommand(pr), folder, context);
	if (ran.kind === "failed") return ran;
	try {
		return { kind: "seen", ...pullRequestLines(ran.output) };
	} catch (error) {
		return { kind: "failed", why: error instanceof Error ? error.message : String(error) };
	}
}

/** The address of the pull request `text` names from the checkout in `folder` (a number, a branch), or why not. */
export async function findPullRequest(
	{ env }: Pick<MachineHost, "env">,
	text: string,
	folder: string,
	context: Context,
): Promise<Ran> {
	return run(env, findCommand(text), folder, context);
}

/** A command's standard output, or why it failed: it didn't start, took too long, exited with a code, said too much. */
export type Ran = { readonly kind: "ran"; readonly output: string } | { readonly kind: "failed"; readonly why: string };

async function run(
	env: MachineHost["env"],
	command: string | readonly string[],
	cwd: string,
	context: Context,
): Promise<Ran> {
	let output = "";
	let errors = "";
	const result = await env.exec(
		command,
		{
			cwd,
			env: { ...QUIET_ENV },
			timeout: CHECK_TIMEOUT_S,
			onOutput: (text, _context, { stream }) => {
				// Past the bound only that it was passed matters.
				if (stream === "stdout") {
					if (output.length <= CHECK_OUTPUT_MAX) output += text;
				} else errors = (errors + text).slice(-500);
			},
		},
		context,
	);
	if (!result.ok) return { kind: "failed", why: result.error.message };
	if (result.value.exitCode !== 0) {
		const said = (errors.trim() || output.trim()).slice(-500);
		return { kind: "failed", why: `exit code ${result.value.exitCode}${said === "" ? "" : `: ${said}`}` };
	}
	if (output.length > CHECK_OUTPUT_MAX)
		return { kind: "failed", why: `more than ${CHECK_OUTPUT_MAX / 1024} KB of output: print only what matters` };
	return { kind: "ran", output };
}
