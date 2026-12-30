// How often watches look, how long they run and how much they say. Data only: every facet imports it.

/** The shortest, the usual and the longest pause between two checks, in seconds. */
export const EVERY_MIN = 10;
export const EVERY_DEFAULT = 30;
export const EVERY_MAX = 3_600;

/** How long a watch runs before it ends by itself, in hours: a command's, a pull request's, and the most. */
export const HOURS_DEFAULT = 24;
export const PR_HOURS_DEFAULT = 7 * 24;
export const HOURS_MAX = 30 * 24;

/** `hours` of a watch without a time limit, and the end its row then has. */
export const NO_LIMIT = 0;

/**
 * How a followed command that is lost runs again, where it may: the pauses before it, by how many times in a row it was
 * lost within `STEADY_MS` of its start; once more than these it stays lost.
 */
export const RERUN_PAUSES_MS = [5_000, 30_000, 120_000, 300_000, 300_000] as const;
export const STEADY_MS = 5 * 60_000;

/** Output read past without telling any is noted this often, in bytes, so little of it is read again after a restart. */
export const PASSED_BYTES = 1024 * 1024;

/** The most watches one conversation runs at once, and all of a session's together. */
export const RUNNING_MAX = 10;
export const SESSION_RUNNING_MAX = 40;

/** How many ended watches one conversation keeps listed, and all of a session's together. */
export const ENDED_KEPT = 10;
export const SESSION_ENDED_KEPT = 40;

/** The longest name, command and pattern. */
export const NAME_MAX = 100;
export const COMMAND_MAX = 10_000;
export const PATTERN_MAX = 500;

/** The most output a check may print: more is refused, since every run is compared with the one before. */
export const CHECK_OUTPUT_MAX = 64 * 1024;

/** How long one run of a check may take, in seconds. */
export const CHECK_TIMEOUT_S = 60;

/** Failed checks in a row before the agent is told, once. */
export const FAILURES_TOLD = 5;

/** The longest pause between checks that keep failing. */
export const BACKOFF_MAX_MS = 10 * 60_000;

/** The lines and characters of one wake message, and those kept to read later. */
export const WAKE_LINES = 50;
export const WAKE_CHARS = 6_000;
export const TAIL_LINES = 200;
export const TAIL_CHARS = 16_000;

/** Followed output is gathered this long before it wakes the agent, and wakes are at least this far apart. */
export const GATHER_MS = 1_000;
export const WAKE_GAP_MS = 5_000;

/** More wakes than this within the window end a watch: its filter is too loose. */
export const NOISY_WAKES = 20;
export const NOISY_WINDOW_MS = 10 * 60_000;

/** How often running watches are checked for their time limit, an archived session and a lost right. */
export const SWEEP_MS = 15_000;

/**
 * `ms` of real time; the end-to-end tests divide it (`MONITOR_TEST_PACE`, read per call: they run the server in their own
 * process).
 */
export function paced(ms: number): number {
	const pace = process.env.MONITOR_TEST_PACE;
	return pace === undefined ? ms : Math.ceil(ms / Number(pace));
}
