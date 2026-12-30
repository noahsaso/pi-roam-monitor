// The box above a session's composer: its running watches, one line each (over a subagent's composer that one's own, over
// the main one all of them, a subagent's with its name), drawn as the conversation's other quiet cards.
// A press on a line opens that watch in place (`watch-details.tsx`): its status, its command and its log so far; the
// one open stays when it ends, until it is closed. A press on the head folds the box to its one line. Nothing shows
// while nothing runs.
//
// Pi Roam has no place for a part there, so the box comes with the composer: `SessionComposer`'s implementation wrapped,
// the one found before this plugin's own takes its place.

import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	Components,
	componentOf,
	ErrorLine,
	ExpandMoreIcon,
	useMessages,
	useRegistry,
	useSelection,
	useThing,
} from "@earendil-works/pi-roam/v1/web";
import type { ComponentEntry } from "@earendil-works/pi-roam/v1/web/kit";
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import { SessionComposer, type SessionComposerProps, WorkingMark } from "@earendil-works/pi-roam/v1/web/transcript";
import { type ComponentType, useEffect, useId, useState } from "react";
import { Watches, type WatchId, WatchKind, type WatchSummary } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./monitor.module.css";
import { DETAILS_READ, kindText, useSubagentName, WatchDetails } from "./watch-details.tsx";

/** Marks a composer this plugin wrapped, in any of its generations: never wrapped again. */
const WRAPPED = Symbol.for("noahsaso.monitor.composer");

/** Gives the page's session composer with the box above it to `give`. Draws nothing. */
export function useBoxedComposer(give: (parts: readonly ComponentEntry[]) => void): void {
	const found = useRegistry(Components)?.get(SessionComposer.name)?.value.component;
	const theirs = found === undefined || WRAPPED in found ? undefined : found;
	const [kept, setKept] = useState<{ readonly component: NonNullable<typeof theirs> }>();
	if (theirs !== undefined && theirs !== kept?.component) setKept({ component: theirs });
	const composer = theirs ?? kept?.component;
	useEffect(() => {
		// Cast: the registry keeps each part under its token's name, with its token's props.
		if (composer !== undefined) give([boxed(composer as ComponentType<SessionComposerProps>)]);
	}, [composer, give]);
}

function boxed(BuiltIn: ComponentType<SessionComposerProps>): ComponentEntry {
	function BoxedComposer(props: SessionComposerProps) {
		return (
			<>
				<MonitorBox {...props} />
				<BuiltIn {...props} />
			</>
		);
	}
	return componentOf(SessionComposer, Object.assign(BoxedComposer, { [WRAPPED]: true }), { replaces: true });
}

const MAIN = ["main"] as const;

/** The box over `conversation`'s composer: a subagent's own watches; over the main one's all of the session's. */
function MonitorBox({ session, conversation }: SessionComposerProps) {
	const agent = useSessionAgent(session, MAIN);
	if (agent.kind !== "ready") return null;
	return <Box session={session} subagent={agent.held.data.main === conversation ? undefined : conversation} />;
}

/** A watch as the box lists it. */
type Line = { readonly watch: WatchId; readonly name: string; readonly summary: WatchSummary };

function Box({ session, subagent }: { readonly session: SessionId; readonly subagent: ConversationKey | undefined }) {
	const { t } = useMessages(messages);
	const listed = useSelection(Watches, { workspace: session });
	const [folded, setFolded] = useState(false);
	const [open, setOpen] = useState<WatchId>();
	const body = useId();
	if (listed.kind !== "ready") return null;
	const lines = listed.rows
		.flatMap(({ row, name, summary }): Line[] =>
			// Cast: the Selection's rows are watches, their summaries the kind's.
			summary === null ? [] : [{ watch: row as unknown as WatchId, name, summary: summary as WatchSummary }],
		)
		.filter(({ summary }) => subagent === undefined || summary.conversation === subagent);
	const running = lines.filter(({ summary }) => summary.standing === "running");
	const shown = lines.filter(({ watch, summary }) => summary.standing === "running" || watch === open);
	if (shown.length === 0) return null;
	return (
		<section aria-label={t("boxTitle")} className={styles.box} data-monitor-box="">
			<button
				aria-controls={body}
				aria-expanded={!folded}
				className={styles.head}
				onClick={() => setFolded(!folded)}
				type="button"
			>
				<span className={styles.title}>{t("boxTitle")}</span>
				<span className={styles.count}>{t("active", running.length)}</span>
			</button>
			<ul className={styles.lines} hidden={folded} id={body}>
				{folded
					? null
					: shown.map((line) => (
							<BoxLine
								key={line.watch}
								line={line}
								onToggle={() => setOpen(open === line.watch ? undefined : line.watch)}
								open={open === line.watch}
								session={session}
								whose={subagent === undefined}
							/>
						))}
			</ul>
		</section>
	);
}

/** One watch: its mark, its name and how it looks; open, its details under it. */
function BoxLine({
	line: { watch, name, summary },
	open,
	onToggle,
	session,
	whose,
}: {
	readonly line: Line;
	readonly open: boolean;
	readonly onToggle: () => void;
	readonly session: SessionId;
	/** Whether to say which subagent it wakes: over the main conversation, not over that subagent's own. */
	readonly whose: boolean;
}) {
	const { t } = useMessages(messages);
	const details = useId();
	const running = summary.standing === "running";
	return (
		<li className={styles.line} data-monitor-line={summary.standing}>
			<button
				aria-controls={details}
				aria-expanded={open}
				className={styles.opener}
				onClick={onToggle}
				type="button"
			>
				<span aria-hidden="true" className={styles.mark}>
					<WorkingMark working={running} />
				</span>
				<span className={styles.name}>{name}</span>
				{whose && summary.conversation !== "" ? (
					<SubagentName conversation={summary.conversation} session={session} />
				) : null}
				<span className={styles.kind}>{kindText(summary.kind, t)}</span>
				<ExpandMoreIcon className={styles.chevron} />
			</button>
			<div hidden={!open} id={details}>
				{open ? <OpenWatch session={session} watch={watch} /> : null}
			</div>
		</li>
	);
}

/** The subagent a watch wakes, beside its name. */
function SubagentName({ session, conversation }: { readonly session: SessionId; readonly conversation: string }) {
	const { t } = useMessages(messages);
	const name = useSubagentName(session, conversation) ?? t("subagent");
	return (
		<span className={styles.whose} data-monitor-whose="">
			{name}
		</span>
	);
}

/** The details of `watch`, held while they show. */
function OpenWatch({ session, watch }: { readonly session: SessionId; readonly watch: WatchId }) {
	const hold = useThing(WatchKind, session, watch, DETAILS_READ);
	if (hold.kind === "ready") return <WatchDetails held={hold.held} session={session} />;
	return hold.kind === "failed" ? <ErrorLine text={hold.error} /> : null;
}
