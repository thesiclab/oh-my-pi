import type { ExtensionUIContext } from "../../extensibility/extensions/types";

export type CaptureEvent = "PreCompact" | "SessionEnd";
export type OwnerEvent = CaptureEvent | "SessionStart" | "Stop";
export type OwnerChoice = "replace" | "compatibility" | "unrelated";
export interface LearningGrant {
	revision: string;
	provider: string;
	id: string;
	origin: string;
	baseUrl: string;
	scope: "work" | "personal";
	storeId: string;
	policy: "review" | "automatic";
	owners: Record<string, OwnerChoice>;
}
export function validGrant(v: unknown): v is LearningGrant {
	if (!v || typeof v !== "object") return false;
	const g = v as Partial<LearningGrant>;
	return (
		[g.revision, g.provider, g.id, g.origin, g.baseUrl, g.storeId].every(
			s => typeof s === "string" && !!s && !/[\p{Cc}\p{Cf}]/u.test(s),
		) &&
		(g.scope === "work" || g.scope === "personal") &&
		(g.policy === "review" || g.policy === "automatic") &&
		!!g.owners &&
		typeof g.owners === "object" &&
		!Array.isArray(g.owners) &&
		Object.entries(g.owners).every(
			([k, c]) => /^[a-f0-9]{64}$/.test(k) && (c === "replace" || c === "compatibility" || c === "unrelated"),
		)
	);
}
const captureEvents: readonly CaptureEvent[] = ["PreCompact", "SessionEnd"];
interface Candidate {
	event: OwnerEvent;
	token: string;
	label: string;
}
/** Shared only by activation and trusted hook receipts. No command parsing or timing changes. */
export class LearningOwners {
	#candidates = new Map<string, Candidate>();
	#choices = new Map<OwnerEvent, Readonly<Record<string, OwnerChoice>>>();
	declare(event: string, identity: string, label: string): string | undefined {
		if (event !== "PreCompact" && event !== "SessionEnd" && event !== "SessionStart" && event !== "Stop") return;
		const token = new Bun.CryptoHasher("sha256").update(identity).digest("hex");
		this.#candidates.set(token, { event, token, label });
		return token;
	}
	activate(grant?: LearningGrant): void {
		this.activateEvents(captureEvents, grant?.owners);
	}
	activateEvents(events: readonly OwnerEvent[], choices?: Readonly<Record<string, OwnerChoice>>): void {
		for (const e of events) {
			if (choices) this.#choices.set(e, choices);
			else this.#choices.delete(e);
		}
	}
	status(event: OwnerEvent): "native" | "off" | "conflict" | "compatibility" {
		const choices = this.#choices.get(event);
		let active = 0,
			unknown = false;
		for (const c of this.#candidates.values())
			if (c.event === event) {
				if (!choices) return "compatibility";
				if (!choices[c.token]) unknown = true;
				if (choices[c.token] === "compatibility") active++;
			}
		return !choices ? "off" : unknown || active > 1 ? "conflict" : active ? "compatibility" : "native";
	}
	native(event: OwnerEvent): boolean {
		return this.status(event) === "native";
	}
	compatibility(token: string): boolean {
		const c = this.#candidates.get(token);
		if (!c) return true;
		return this.#choices.get(c.event)?.[token] !== "replace";
	}
	async choose(
		ui: Pick<ExtensionUIContext, "select">,
		events: readonly OwnerEvent[] = captureEvents,
	): Promise<Record<string, OwnerChoice> | undefined> {
		const choices: Record<string, OwnerChoice> = {};
		const kept = new Set<OwnerEvent>();
		for (const c of this.#candidates.values()) {
			if (!events.includes(c.event)) continue;
			const selected = await ui.select(`Which adapter owns ${c.event}?\nTrusted hook: ${JSON.stringify(c.label)}`, [
				"Unrelated hook: keep it",
				"Essence hook: replace with native",
				...(kept.has(c.event) ? [] : ["Essence hook: keep compatibility owner"]),
				"Cancel",
			]);
			if (selected === "Unrelated hook: keep it") choices[c.token] = "unrelated";
			else if (selected === "Essence hook: replace with native") choices[c.token] = "replace";
			else if (selected === "Essence hook: keep compatibility owner" && !kept.has(c.event)) {
				choices[c.token] = "compatibility";
				kept.add(c.event);
			} else return;
		}
		return choices;
	}
}
const byLaunch = new WeakMap<NodeJS.ProcessEnv, LearningOwners>();
export function ownersForLaunch(launch: NodeJS.ProcessEnv): LearningOwners {
	let owners = byLaunch.get(launch);
	if (!owners) byLaunch.set(launch, (owners = new LearningOwners()));
	return owners;
}
