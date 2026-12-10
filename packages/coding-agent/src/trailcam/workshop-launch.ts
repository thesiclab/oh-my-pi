import type { Args } from "../cli/args";
import type { ModelRegistry } from "../config/model-registry";
import {
	disabledProviderIds,
	resolveAgentModelSelection,
	resolveModelOverride,
	resolveSessionModelSelector,
} from "../config/model-resolver";
import type { Settings } from "../config/settings";
import { cfgTaskAgentModelOverrides, cfgTaskDisabledAgents } from "../task/settings";
import { sanitizeDisplayWarnings } from "../utils/render-utils";
import { WORKER_UNAVAILABLE, WORKSHOP_WORKER } from "./workshop";

export function workshopTaskEnabled(args: Pick<Args, "tools" | "noTools">, settings: Settings): boolean {
	return (
		(args.tools ? args.tools.includes("task") : !args.noTools) &&
		!cfgTaskDisabledAgents.get(settings).includes("task")
	);
}

/** A local catalog/auth check, not a network request or login. */
export function workshopWorkerWarning(settings: Settings, registry: ModelRegistry): string | undefined {
	const { patterns } = resolveAgentModelSelection({
		settings,
		settingsOverride: cfgTaskAgentModelOverrides.get(settings).task,
		agentModel: "@task",
	});
	if (patterns.length === 0) return undefined;
	const disabled = disabledProviderIds(settings);
	if (patterns.length === 1 && patterns[0] === WORKSHOP_WORKER) {
		const selected = resolveSessionModelSelector(registry, WORKSHOP_WORKER);
		return selected && !disabled.has(selected.model.provider) ? undefined : WORKER_UNAVAILABLE;
	}
	const available = registry.getAvailable().filter(model => !disabled.has(model.provider));
	if (resolveModelOverride(patterns, { getAvailable: () => available }, settings).model) return undefined;
	return sanitizeDisplayWarnings([
		`Workshop worker ${patterns.join(", ")} is unavailable. Check the provider or choose another task model in /agents.`,
	])[0];
}
