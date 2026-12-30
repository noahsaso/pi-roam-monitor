// The monitor plugin on the page: the box above the composer and its button in it
// (`monitor-box.tsx`), a watch's Settings face (it has no
// view: opening one shows that), its tools kind's page, its texts.

import { contribute, defineFacet, type InputOf, sessionOf, Translations } from "@earendil-works/pi-roam/v1";
import {
	CheckRow,
	Components,
	type MakeProps,
	MonitoringIcon,
	pageHold,
	RowNote,
	type ThingSettingsProps,
	thingPage,
	useMakeState,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import type { ComponentEntry } from "@earendil-works/pi-roam/v1/web/kit";
import { composerPart, entryRenderer } from "@earendil-works/pi-roam/v1/web/transcript";
import { MONITOR_SWITCHES, MonitorToolsKind, WatchKind, Woke } from "./contract.ts";
import { messages } from "./messages.ts";
import { MonitorButton, useBoxedComposer } from "./monitor-box.tsx";
import { monitorPlugin } from "./plugin.ts";
import { DETAILS_READ, WatchDetails } from "./watch-details.tsx";
import { WokeMessage } from "./woke.tsx";

export default defineFacet((host, self) => {
	self.contribute(Translations, messages.translations);
	thingPage(self, WatchKind, {
		title: messages.message("kindTitle"),
		icon: MonitoringIcon,
		views: [],
		make: { component: AskTheAgent },
		settings: { component: WatchSettings, read: DETAILS_READ },
	});
	entryRenderer(self, Woke, WokeMessage);
	composerPart(self, { slot: "controls", part: monitorPlugin.id("box"), component: MonitorButton });
	switchesPage(self, MonitorToolsKind, {
		makeRow: CheckRow,
		title: messages.message("toolsTitle"),
		icon: MonitoringIcon,
		switches: MONITOR_SWITCHES,
		note: messages.message("toolsNote"),
		hiddenLine: messages.message("toolsHidden"),
		labels: {
			follow: { label: messages.message("toolFollow") },
			check: { label: messages.message("toolCheck") },
			pr: { label: messages.message("toolPr") },
			list: { label: messages.message("toolList") },
			read: { label: messages.message("toolRead") },
			stop: { label: messages.message("toolStop") },
		},
	});
	let give = (_parts: readonly ComponentEntry[]) => {};
	contribute(host, monitorPlugin.id("composer"), (own) => {
		const parts = own.writable<readonly ComponentEntry[]>([]);
		own.contribute(Components, parts);
		give = (now) => parts.set(now);
	});
	const giveNow = (parts: readonly ComponentEntry[]) => give(parts);
	pageHold(self, function BoxedComposerHold() {
		useBoxedComposer(giveNow);
		return null;
	});
});

function WatchSettings({ held, workspace }: ThingSettingsProps<typeof WatchKind, typeof DETAILS_READ>) {
	return <WatchDetails held={held} session={sessionOf(workspace)} />;
}

/** Under "+ New": a watch is the agent's to start, so the form only says so. */
function AskTheAgent({ onState }: MakeProps<InputOf<typeof WatchKind>>) {
	const { t } = useMessages(messages);
	useMakeState(onState, () => ({ kind: "missing", line: t("notASession") }), [t]);
	return <RowNote>{t("notASession")}</RowNote>;
}
