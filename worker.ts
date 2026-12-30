// The monitor plugin on a session's worker: the monitor tools (`tools.ts`) through the monitor tools thing in effect,
// each while its switch is on, with the kind's own make, config and switch. A watch starts where the calling
// conversation works, read from the open harness at the call.

import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { SessionHarness, switchedTools, switchesTools } from "@earendil-works/pi-roam/v1/worker/harness";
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
	// The tools read the open harness: from a host-lifetime object of its own, as a facet's setup only contributes.
	contribute(host, monitorPlugin.id("agent"), (own) => {
		const harness = own.registry(SessionHarness);
		switchedTools(
			own,
			MonitorToolsKind,
			monitorTools(async (conversation, context) => harness.value?.location(conversationKey(conversation), context)),
		);
	});
});
