// The monitor plugin on a session's worker: the monitor tools (`tools.ts`) through the monitor tools thing in effect,
// each while its switch is on, with the kind's own make, config and switch. A watch starts where the calling
// conversation works and wakes that conversation, both read at the call. The kind's own tools stay the main agent's.

import { contribute, defineFacet, until } from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	SessionHarness,
	SessionSettings,
	switchedTools,
	switchesTools,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { MONITOR_SWITCHES, MonitorToolsKind } from "./contract.ts";
import { monitorPlugin } from "./plugin.ts";
import { MONITOR_DESCRIPTION, MONITOR_INSTRUCTIONS, monitorTools } from "./tools.ts";

export default defineFacet((host, self) => {
	switchesTools(self, MonitorToolsKind, {
		description: MONITOR_DESCRIPTION,
		instructions: MONITOR_INSTRUCTIONS,
		names: MONITOR_SWITCHES,
		seed: "Monitor tools",
		scope: "main",
	});
	// The tools read the session's registries: from a host-lifetime object of its own, as a facet's setup only contributes.
	contribute(host, monitorPlugin.id("agent"), (own) => {
		const harness = own.registry(SessionHarness);
		const settings = own.registry(SessionSettings);
		switchedTools(
			own,
			MonitorToolsKind,
			monitorTools({
				location: async (conversation, context) => harness.value?.location(conversationKey(conversation), context),
				subagent: async (conversation, context) => {
					const now = await until(settings, (value) => value?.known === true, context);
					const key = conversationKey(conversation);
					// Every other conversation is the main one, or was it before a handoff: its watches wake the main one.
					const isSubagent =
						now?.known === true && key !== now.main && now.conversations.get(key)?.name !== undefined;
					return isSubagent ? key : undefined;
				},
				nameOf: (conversation) => {
					const now = settings.value;
					// Cast: a key as the server stored it, looked up only.
					return now?.known === true ? now.conversations.get(conversation as ConversationKey)?.name : undefined;
				},
			}),
		);
	});
});
