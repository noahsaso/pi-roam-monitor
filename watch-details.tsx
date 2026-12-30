// One watch opened: how it stands, what it runs and where, what wakes the agent, and its log so far, live. The box above
// the composer opens it in place; a watch's Settings face shows the same.

import type { EpochMs, MessagesOf, SessionId, Translator } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ErrorLine, type ThingSettingsProps, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import { useOpenConversation } from "@earendil-works/pi-roam/v1/web/transcript";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import type { Standing, WatchKind, WatchKindName, WatchState } from "./contract.ts";
import { NO_LIMIT } from "./limits.ts";
import { messages } from "./messages.ts";
import styles from "./monitor.module.css";

/** What the details read. */
export const DETAILS_READ = ["watch", "sees"] as const;

/** The plugin's translator. */
type T = Translator<typeof messages.namespace, MessagesOf<typeof messages>>;

/** A watch held with what the details read. */
type Held = ThingSettingsProps<typeof WatchKind, typeof DETAILS_READ>["held"];

/** The details of `held` (see the file's head). */
export function WatchDetails({ held, session }: { readonly held: Held; readonly session: SessionId }) {
	const { t } = useMessages(messages);
	const { watch, sees } = held.data;
	const edit = held.can.edit;
	const action = useAction(edit);
	const looked = sees.lookedAt === 0 ? undefined : t("lookedAt", timeOf(sees.lookedAt));
	return (
		<div className={styles.details} data-monitor-details="">
			<dl className={styles.facts}>
				<Fact label={t("status")}>
					<span className={styles.status}>
						<span>
							{[
								standingText(watch, t),
								...(watch.standing === "running" && looked !== undefined ? [looked] : []),
							].join(" · ")}
						</span>
						{edit === undefined || watch.standing !== "running" ? null : (
							<button
								className={styles.stop}
								data-monitor-stop=""
								disabled={action.pending}
								onClick={() => action.run((ctx) => edit.stop({}, ctx))}
								type="button"
							>
								{t("stop")}
							</button>
						)}
					</span>
				</Fact>
				<Fact label={t(watch.kind === "pr" ? "pullRequest" : "command")}>
					<code className={styles.code}>{watch.command}</code>
				</Fact>
				{watch.kind === "pr" ? null : (
					<Fact label={t("folder")}>
						<code className={styles.code}>{watch.folder}</code>
					</Fact>
				)}
				{watch.match === "" ? null : (
					<Fact label={t("wakesOn")}>
						<code className={styles.code}>{watch.match}</code>
					</Fact>
				)}
				{watch.until === "" ? null : (
					<Fact label={t("endsOn")}>
						<code className={styles.code}>{watch.until}</code>
					</Fact>
				)}
				{watch.conversation === "" ? null : (
					<Fact label={t("wakesSubagent")}>
						{/* Cast: the kind's state holds a subagent's key. */}
						<SubagentLink conversation={watch.conversation as ConversationKey} session={session} />
					</Fact>
				)}
				<Fact label={t("wakes")}>
					{watch.wakes === 0 ? "0" : t("wakesLast", watch.wakes, timeOf(watch.wokeAt))}
				</Fact>
				{watch.standing === "running" ? (
					<Fact label={t("endsAt")}>{watch.endsAt === NO_LIMIT ? t("noLimit") : dayOf(watch.endsAt)}</Fact>
				) : null}
				{watch.restart ? <Fact label={t("afterLoss")}>{t("runsAgain")}</Fact> : null}
			</dl>
			<Log label={t("log")} text={sees.log === "" ? t("noLog") : sees.log} />
			<ErrorLine text={action.error} />
		</div>
	);
}

const SUBAGENTS = ["subagents"] as const;

/** The name of subagent `conversation`, as this page knows it; none for one archived, or while its list loads. */
export function useSubagentName(session: SessionId, conversation: string): string | undefined {
	const agent = useSessionAgent(session, SUBAGENTS);
	if (agent.kind !== "ready") return undefined;
	return agent.held.data.subagents.rows.find((row) => row.conversation === conversation)?.name ?? undefined;
}

/** The subagent a watch wakes: its name, which opens it where the page can. */
function SubagentLink({
	session,
	conversation,
}: {
	readonly session: SessionId;
	readonly conversation: ConversationKey;
}) {
	const { t } = useMessages(messages);
	const name = useSubagentName(session, conversation) ?? t("subagent");
	const open = useOpenConversation();
	if (open === undefined) return name;
	return (
		<button className={styles.link} data-monitor-subagent="" onClick={() => open(conversation)} type="button">
			{name}
		</button>
	);
}

/** A label and what it names. */
function Fact({ label, children }: { readonly label: string; readonly children: ReactNode }) {
	return (
		<div className={styles.fact}>
			<dt>{label}</dt>
			<dd>{children}</dd>
		</div>
	);
}

/** How near its end a log counts as read to the end, in pixels. */
const AT_END = 24;

/** The log: its end shown, and followed while the reader is there; scrolled up, it stays where it is. */
function Log({ label, text }: { readonly label: string; readonly text: string }) {
	const box = useRef<HTMLPreElement>(null);
	const follows = useRef(true);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new text moves the end.
	useLayoutEffect(() => {
		const log = box.current;
		if (log !== null && follows.current) log.scrollTop = log.scrollHeight;
	}, [text]);
	return (
		<pre
			aria-label={label}
			className={styles.log}
			data-monitor-log=""
			onScroll={({ currentTarget: log }) => {
				follows.current = log.scrollHeight - log.scrollTop - log.clientHeight < AT_END;
			}}
			ref={box}
			role="log"
			// biome-ignore lint/a11y/noNoninteractiveTabindex: the keyboard scrolls it.
			tabIndex={0}
		>
			{text}
		</pre>
	);
}

/** How a watch stands, in words. */
export function standingText({ standing, exitCode }: Pick<WatchState, "standing" | "exitCode">, t: T): string {
	return standing === "exited" ? t("exited", exitCode) : t(standing satisfies Exclude<Standing, "exited">);
}

/** How a watch of `kind` looks, in a word or two. */
export function kindText(kind: WatchKindName, t: T): string {
	return kind === "check" ? t("checking") : t(kind);
}

/** Time `at` of the day, in the reader's zone. */
function timeOf(at: EpochMs): string {
	return new Date(at).toLocaleTimeString(undefined, { timeStyle: "medium" });
}

/** Time `at` with its day, to the minute. */
function dayOf(at: EpochMs): string {
	return new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
