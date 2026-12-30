// The box above a session's composer: its running watches, one line each (over a subagent's composer that one's own, over
// the main one all of them, a subagent's with its name), drawn as the conversation's other quiet cards.
// A press on a line opens that watch in place (`watch-details.tsx`): its status, its command and its log so far; the
// one open stays when it ends, until it is closed. A press on the head folds the box into a thin chip with how many run,
// which brings it back. In a narrow page it starts folded. Nothing shows while nothing runs.
//
// Pi Roam has no place for a part there, so the box comes with the composer: `SessionComposer`'s implementation wrapped,
// the one found before this plugin's own takes its place.

import { Chip } from "@earendil-works/elanor-react";
import { oneOf, type SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	ChevronRightIcon,
	Components,
	componentOf,
	ErrorLine,
	ExpandLessIcon,
	ExpandMoreIcon,
	plugin,
	useMessages,
	useNarrowViewport,
	usePageSlot,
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

/** Whether the box shows, kept per person on this device: until they choose, it does where there is room for it. */
const Shows = plugin("noahsaso.monitor").pageSlot<"auto" | "open" | "folded">("box", {
	initial: "auto",
	stored: { version: 1, schema: oneOf("auto", "open", "folded") },
});

/** Whether the box is folded into its button, and the choice of it. */
function useFolded(): readonly [folded: boolean, fold: (folded: boolean) => void] {
	const [shows, choose] = usePageSlot(Shows);
	const narrow = useNarrowViewport();
	return [shows === "auto" ? narrow : shows === "folded", (folded) => choose(folded ? "folded" : "open")];
}

/** A watch as the box lists it. */
type Line = { readonly watch: WatchId; readonly name: string; readonly summary: WatchSummary };

/** The watches that belong over a composer, and whether it is the main conversation's; none while they load. */
type Lines = { readonly lines: readonly Line[]; readonly main: boolean };

/** What belongs over `conversation`'s composer: a subagent's own watches; over the main one's all of the session's. */
function useLines(session: SessionId, conversation: ConversationKey): Lines | undefined {
	const agent = useSessionAgent(session, MAIN);
	const listed = useSelection(Watches, { workspace: session });
	if (agent.kind !== "ready" || listed.kind !== "ready") return undefined;
	const main = agent.held.data.main === conversation;
	const lines = listed.rows
		.flatMap(({ row, name, summary }): Line[] =>
			// Cast: the Selection's rows are watches, their summaries the kind's.
			summary === null ? [] : [{ watch: row as unknown as WatchId, name, summary: summary as WatchSummary }],
		)
		.filter(({ summary }) => main || summary.conversation === conversation);
	return { lines, main };
}

const isRunning = ({ summary }: Line) => summary.standing === "running";

/** The box, or folded its chip: how many watches run, which brings it back. Nothing while none does. */
function MonitorBox({ session, conversation }: SessionComposerProps) {
	const { t } = useMessages(messages);
	const listed = useLines(session, conversation);
	const [folded, fold] = useFolded();
	const [open, setOpen] = useState<WatchId>();
	if (listed === undefined) return null;
	const { lines, main } = listed;
	const active = lines.filter(isRunning);
	if (folded) return <FoldedBox active={active} onUnfold={() => fold(false)} />;
	const shown = lines.filter((line) => isRunning(line) || line.watch === open);
	if (shown.length === 0) return null;
	return (
		<section aria-label={t("boxTitle")} className={styles.box} data-monitor-box="">
			<button
				aria-label={t("fold")}
				className={styles.head}
				data-monitor-fold=""
				onClick={() => fold(true)}
				type="button"
			>
				<span className={styles.title}>{t("boxTitle")}</span>
				<span className={styles.count}>{t("active", active.length)}</span>
				<ExpandMoreIcon className={styles.chevron} />
			</button>
			<ul className={styles.lines}>
				{shown.map((line) => (
					<BoxLine
						key={line.watch}
						line={line}
						onToggle={() => setOpen(open === line.watch ? undefined : line.watch)}
						open={open === line.watch}
						session={session}
						whose={main}
					/>
				))}
			</ul>
		</section>
	);
}

/**
 * The folded box: a chip under the one that says which subagents work, drawn as that is, so their marks and words line
 * up: the first of the `active` watches by its name, the others as a number. Nothing while none runs.
 */
function FoldedBox({ active, onUnfold }: { readonly active: readonly Line[]; readonly onUnfold: () => void }) {
	const { t } = useMessages(messages);
	const [first, ...others] = active;
	if (first === undefined) return null;
	return (
		<div className={styles.foldedLine}>
			<Chip.Root
				className={styles.folded}
				data-monitor-unfold=""
				render={
					<button aria-expanded={false} aria-label={t("unfold", active.length)} onClick={onUnfold} type="button" />
				}
				variant="soft"
			>
				<Chip.Icon>
					<WorkingMark working />
				</Chip.Icon>
				<span>{t("watching")}</span>
				<span className={styles.foldedName}>{first.name}</span>
				{others.length === 0 ? null : <span className={styles.foldedMore}>{t("more", others.length)}</span>}
				<ExpandLessIcon className={styles.chevron} />
			</Chip.Root>
		</div>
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
				<ChevronRightIcon className={styles.chevron} />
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
