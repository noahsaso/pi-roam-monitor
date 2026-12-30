// A watch's message in the conversation, under its sender's line ("Monitor: Dev server errors"): the lines that woke the
// agent, and how the watch ended if it did. What the agent reads beside them (ids, what the lines are) is left out.

import { useMessages } from "@earendil-works/pi-roam/v1/web";
import type { EntryRendererProps } from "@earendil-works/pi-roam/v1/web/transcript";
import type { Told, WokeData } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./monitor.module.css";
import { standingText } from "./watch-details.tsx";

/** The message (see the file's head). */
export function WokeMessage({ entry }: EntryRendererProps<WokeData>) {
	const { t } = useMessages(messages);
	return (
		<div className={styles.woke} data-monitor-woke="">
			{entry.data.subagent === undefined ? null : (
				<span className={styles.left}>{t("instead", entry.data.subagent)}</span>
			)}
			{entry.data.told.map((told, at) => (
				<ToldLines key={`${String(at)}`} told={told} />
			))}
		</div>
	);
}

function ToldLines({ told }: { readonly told: Told }) {
	const { t } = useMessages(messages);
	const { lines, left, standing, failing, note } = told;
	return (
		<>
			{failing === "" ? null : <span>{t("failing", failing)}</span>}
			{note === undefined ? null : <span>{t(note)}</span>}
			{standing === "running" || note === "byMain" ? null : <span>{standingText(told, t)}</span>}
			{left === 0 ? null : <span className={styles.left}>{t("linesLeft", left)}</span>}
			{lines.length === 0 ? null : <pre className={styles.said}>{lines.join("\n")}</pre>}
		</>
	);
}
