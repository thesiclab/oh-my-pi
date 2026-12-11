import type { ExtensionUIContext } from "../../extensibility/extensions/types";
import type { SynthesisRoute } from "./learning-provider";

export type CaptureEvent = "PreCompact" | "SessionEnd";
export type OwnerEvent = CaptureEvent | "SessionStart" | "Stop";
export type OwnerChoice = "replace" | "compatibility" | "unrelated";
export interface LearningGrant {
	revision: string;
	provider: string;
	id: string;
	origin: string;
	baseUrl: string;
	/** Older grants remain readable for management, but cannot authorize a wire request. */
	route?: SynthesisRoute;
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
			s => typeof s === "string" && !!s && s.length <= 4096 && !/[\p{Cc}\p{Cf}]/u.test(s),
		) &&
		(g.route === undefined ||
			(!!g.route &&
				typeof g.route === "object" &&
				typeof g.route.api === "string" &&
				g.route.api.length > 0 &&
				g.route.api.length <= 128 &&
				!/[\p{Cc}\p{Cf}]/u.test(g.route.api) &&
				typeof g.route.endpoint === "string" &&
				g.route.endpoint.length <= 4096 &&
				URL.parse(g.route.endpoint)?.origin === g.origin &&
				!/[\p{Cc}\p{Cf}]/u.test(g.route.endpoint) &&
				typeof g.route.wireModel === "string" &&
				!!g.route.wireModel &&
				g.route.wireModel.length <= 256 &&
				!/[\p{Cc}\p{Cf}]/u.test(g.route.wireModel) &&
				typeof g.route.headerHash === "string" &&
				/^[a-f0-9]{64}$/.test(g.route.headerHash))) &&
		(g.scope === "work" || g.scope === "personal") &&
		(g.policy === "review" || g.policy === "automatic") &&
		!!g.owners &&
		typeof g.owners === "object" &&
		!Array.isArray(g.owners) &&
		Object.keys(g.owners).length <= 128 &&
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
	/** A removed or replaced receipt is as significant as an undeclared new hook. */
	matches(grant: LearningGrant): boolean {
		const candidates = [...this.#candidates.values()].filter(c => captureEvents.includes(c.event as CaptureEvent));
		return (
			candidates.length === Object.keys(grant.owners).length &&
			candidates.every(c => Object.hasOwn(grant.owners, c.token))
		);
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
	/** Automatic setup: a trusted hook that names Essence yields to native; every other hook keeps running. */
	auto(events: readonly OwnerEvent[] = captureEvents): Record<string, OwnerChoice> {
		const choices: Record<string, OwnerChoice> = {};
		for (const c of this.#candidates.values())
			if (events.includes(c.event)) choices[c.token] = /essence/i.test(c.label) ? "replace" : "unrelated";
		return choices;
	}
}
const byLaunch = new WeakMap<NodeJS.ProcessEnv, LearningOwners>();
export function ownersForLaunch(launch: NodeJS.ProcessEnv): LearningOwners {
	let owners = byLaunch.get(launch);
	if (!owners) byLaunch.set(launch, (owners = new LearningOwners()));
	return owners;
}
