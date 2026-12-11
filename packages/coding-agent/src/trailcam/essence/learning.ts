import * as fs from "node:fs";
import * as path from "node:path";
import { isRecord } from "@oh-my-pi/pi-utils";
import { withFileLock } from "@oh-my-pi/pi-utils/file-lock";
import type { ExtensionContext } from "../../extensibility/extensions/types";
import type { ModelRegistry } from "../../config/model-registry";
import type { Description, EssenceClient } from "./client";
import type { Consent, EssenceProfile } from "./consent";
import { learningSession, readLearningRange, SessionFloor } from "./learning-journal";
import { type CaptureEvent, type LearningGrant, LearningOwners } from "./learning-owners";
import { type LearningPayload, runSynthesis, supportsSynthesisModel, SynthesisError } from "./learning-provider";
import { LearningQueue, type Work } from "./learning-queue";
import { type LearningInterval, type LearningSlice, learningSlices } from "./learning-slice";

function available(engine: Description) {
	return (
		engine.storeFormats.write.includes(1) &&
		["synthesis", "proposal", "history"].every(k => engine.capabilities[k] === 1)
	);
}
function storeIdentity(store: string): string {
	const s = fs.lstatSync(store, { bigint: true });
	if (!s.isDirectory() || fs.realpathSync.native(store) !== store) throw new SynthesisError("unavailable");
	return `${s.dev}:${s.ino}`;
}
function bodySource(work: Work, interval: LearningInterval) {
	const { profileId, sessionId, branchId } = work;
	const { firstId, lastId, start, end } = interval;
	return { profileId, sessionId, branchId, firstId, lastId, start, end };
}
function intervalMatches(a: LearningInterval, b: LearningInterval) {
	return a.start === b.start && a.end === b.end && a.firstId === b.firstId && a.lastId === b.lastId;
}
function sameGrant(value: Consent | undefined, store: string, g: LearningGrant) {
	return (
		value?.mode === "fresh" &&
		value.path === store &&
		value.scope === g.scope &&
		value.learning !== false &&
		value.learning.revision === g.revision &&
		JSON.stringify(value.learning) === JSON.stringify(g) &&
		storeIdentity(store) === g.storeId
	);
}
function commandFree(registry: ModelRegistry, provider: string): boolean {
	return (
		!registry.hasCommandBackedApiKey(provider) &&
		!registry.authStorage.credentials
			.list(provider)
			.some(({ credential }) => credential.type === "api_key" && credential.key.startsWith("!"))
	);
}
type Active = {
	store: string;
	grant: LearningGrant;
	queue: LearningQueue;
	floor: SessionFloor;
	sessionId: string;
	ctx: ExtensionContext;
	abort: AbortController;
};
export class LearningRuntime {
	#active?: Active;
	#draining?: Promise<void>;
	#epoch = 0;
	#previews = new Map<string, { snapshot: string; payload: LearningPayload }>();
	constructor(
		readonly profile: EssenceProfile,
		readonly client: EssenceClient,
		readonly owners: LearningOwners,
	) {}
	stop(keepEventOwner = false) {
		this.#epoch++;
		const a = this.#active;
		this.#active = undefined;
		if (!keepEventOwner) this.owners.activate();
		this.#previews.clear();
		if (!a) return;
		a.abort.abort();
		if (this.#draining) void this.#draining.finally(() => a.queue[Symbol.dispose]());
		else a.queue[Symbol.dispose]();
	}
	async start(ctx: ExtensionContext, saved: Consent | undefined, engine: Description) {
		this.stop();
		if (
			saved?.mode !== "fresh" ||
			!saved.learning ||
			!available(engine) ||
			!ctx.hasUI ||
			ctx.mode !== "tui" ||
			!ctx.sessionManager.getSessionFile() ||
			!learningSession(ctx.sessionManager.getHeader()) ||
			ctx.sessionManager.getEntries().some(e => e.type === "session_init")
		)
			return;
		const grant = saved.learning,
			epoch = this.#epoch;
		await withFileLock(this.profile.file, async () => {
			if (epoch !== this.#epoch || !sameGrant(this.profile.read(), saved.path, grant)) return;
			const queue = new LearningQueue(path.dirname(this.profile.file));
			queue.bind(grant.revision);
			this.owners.activate(grant);
			this.#active = {
				store: saved.path,
				grant,
				queue,
				ctx,
				sessionId: ctx.sessionManager.getSessionId(),
				floor: new SessionFloor(ctx.sessionManager, queue.captureGeneration(grant.revision)),
				abort: new AbortController(),
			};
		});
		this.schedule();
	}
	capture(ctx: ExtensionContext, event: CaptureEvent) {
		const a = this.#active;
		if (
			!a ||
			ctx.mode !== "tui" ||
			!ctx.hasUI ||
			a.sessionId !== ctx.sessionManager.getSessionId() ||
			!ctx.sessionManager.getSessionFile()
		)
			return;
		try {
			if (!this.owners.native(event) || !sameGrant(this.profile.read(), a.store, a.grant)) return;
			a.floor.capture(ctx.sessionManager, a.queue, a.grant.storeId, this.profile.name, a.grant.revision);
		} catch {
			ctx.ui.notify("Essence: capture_failed", "warning");
		}
	}
	schedule() {
		const a = this.#active;
		if (!a) return;
		setImmediate(() => {
			if (this.#active === a) void this.drainIdle();
		});
	}
	drainIdle(): Promise<void> | undefined {
		const a = this.#active;
		if (!a || this.#draining) return this.#draining;
		if (a.abort.signal.aborted || !a.ctx.isIdle() || a.ctx.hasPendingMessages()) return;
		this.#draining = this.#drain(a)
			.catch(() => {
				if (a === this.#active) a.ctx.ui.notify("Essence: drain_failed", "warning");
			})
			.finally(() => {
				this.#draining = undefined;
				if (this.#active && this.#active !== a) this.schedule();
			});
		return this.#draining;
	}
	async #drain(a: Active) {
		while (
			a === this.#active &&
			a.ctx.isIdle() &&
			a.queue.active(a.grant.revision) &&
			sameGrant(this.profile.read(), a.store, a.grant)
		) {
			if (!this.owners.native("PreCompact") && !this.owners.native("SessionEnd")) return;
			const w = a.queue.next(a.grant.revision);
			if (!w) return;
			await this.#process(a, w, false);
		}
	}
	async #process(a: Active, w: Work, preview: boolean): Promise<void> {
		let attempt: Work | undefined;
		const { grant: g, store: path, queue: q, ctx, abort } = a;
		const valid = () => this.#active === a && !abort.signal.aborted && sameGrant(this.profile.read(), path, g);
		try {
			if (!valid() || w.storeId !== g.storeId || w.profileId !== this.profile.name)
				throw new SynthesisError("consent_changed");
			const branch = await readLearningRange(w);
			const source = bodySource(w, w);
			const state = await this.client.request("proposal.status", {
				path,
				source,
			});
			if (!isRecord(state)) throw new SynthesisError("unavailable");
			if (["approved", "rejected", "pending"].some(s => s === state.status)) {
				if (!preview) q.finish(w, "ready");
				return;
			}
			let intervals: [number, number][] = [[w.start, w.end]];
			if (state.status === "overlap") {
				const { profileId, sessionId, branchId } = w;
				const rs = await this.client.request("proposal.cursors", {
					path,
					profileId,
					sessionId,
					branchId,
				});
				if (
					!isRecord(rs) ||
					!Array.isArray(rs.accepted) ||
					!Array.isArray(rs.rejected) ||
					!Array.isArray(rs.pending)
				)
					throw new SynthesisError("conflict");
				for (const r of [...rs.accepted, ...rs.rejected, ...rs.pending]) {
					if (
						!isRecord(r) ||
						r.profileId !== profileId ||
						r.sessionId !== sessionId ||
						r.branchId !== branchId ||
						typeof r.start !== "number" ||
						typeof r.end !== "number" ||
						!Number.isSafeInteger(r.start) ||
						!Number.isSafeInteger(r.end) ||
						r.start < 0 ||
						r.end < r.start
					)
						throw new SynthesisError("conflict");
					const start = r.start,
						end = r.end;
					intervals = intervals.flatMap(([x, y]): [number, number][] =>
						y < start || x > end
							? [[x, y]]
							: [
									...(x < start ? [[x, start - 1] as [number, number]] : []),
									...(y > end ? [[end + 1, y] as [number, number]] : []),
								],
					);
				}
				if (intervals.length === 1 && intervals[0][0] === w.start && intervals[0][1] === w.end)
					throw new SynthesisError("conflict");
			} else if (state.status !== "unseen") throw new SynthesisError("unavailable");
			const slices: LearningSlice[] = [];
			for (const [from, to] of intervals) for (const s of learningSlices(branch, from, to)) slices.push(s);
			const s = slices[0];
			if (!preview && (!s || slices.length !== 1 || !intervalMatches(s, w))) {
				q.split(w, slices);
				return;
			}
			if (!s) return;
			if ("reason" in s) {
				if (!preview) q.finish(w, "ready", s.reason);
				return;
			}
			const model = ctx.modelRegistry.find(g.provider, g.id);
			if (
				!model ||
				model.id !== g.id ||
				model.provider !== g.provider ||
				!supportsSynthesisModel(model) ||
				!commandFree(ctx.modelRegistry, model.provider) ||
				model.baseUrl !== g.baseUrl ||
				new URL(model.baseUrl).origin !== g.origin
			)
				throw new SynthesisError("unavailable");
			const key = await ctx.modelRegistry.getApiKey(model, undefined, {
				signal: abort.signal,
			});
			if (!key || !valid()) throw new SynthesisError("consent_changed");
			const base = {
				path,
				model: { provider: g.provider, id: g.id },
				source: bodySource(w, s),
			};
			const p = await this.client.request("proposal.prepare", {
				...base,
				messages: s.messages,
			});
			if (
				!isRecord(p) ||
				typeof p.snapshotId !== "string" ||
				!p.snapshotId ||
				typeof p.system !== "string" ||
				typeof p.prompt !== "string"
			)
				throw new SynthesisError("unavailable");
			const token = JSON.stringify(base.source),
				expected = this.#previews.get(token);
			if (!preview && expected && expected.snapshot !== p.snapshotId) throw new SynthesisError("conflict");
			const result = await runSynthesis(model, key, {
				provider: g.provider,
				model: g.id,
				origin: g.origin,
				system: p.system,
				prompt: p.prompt,
				signal: abort.signal,
				expected: preview ? undefined : expected?.payload,
				claim: preview
					? undefined
					: send => {
							const { promise, resolve, reject } = Promise.withResolvers<Response | false>();
							void withFileLock(this.profile.file, async () => {
								if (!valid() || !(attempt = q.attempt(w))) {
									resolve(false);
									return;
								}
								// Adopt the response promise, but leave the lock immediately after starting the request.
								resolve(send());
							}).catch(reject);
							return promise;
						},
			});
			if (result.kind === "preview") {
				if (!valid()) return;
				this.#previews.clear();
				this.#previews.set(token, {
					snapshot: p.snapshotId,
					payload: result.payload,
				});
				await ctx.ui.editor(
					`Exact outbound JSON • ${result.payload.endpoint} • close without sending`,
					result.payload.body,
				);
				return;
			}
			const owned = attempt;
			if (!owned) throw new SynthesisError("consent_changed");
			await withFileLock(this.profile.file, async () => {
				if (!valid() || !q.current(owned)) throw new SynthesisError("consent_changed");
				const r = await this.client.request("proposal.record", {
					...base,
					snapshotId: p.snapshotId,
					output: result.output,
				});
				if (
					!isRecord(r) ||
					typeof r.proposalId !== "string" ||
					!["pending", "approved", "rejected"].some(s => s === r.status)
				)
					throw new SynthesisError("unavailable");
				if (r.status === "pending" && g.policy === "automatic" && valid() && q.current(owned))
					await this.client.request("proposal.approve", {
						path,
						proposalId: r.proposalId,
					});
				q.finish(owned, "attempted");
				this.#previews.delete(token);
			});
		} catch (e) {
			const reason = e instanceof SynthesisError ? e.code : "invalid_source";
			if (preview) {
				ctx.ui.notify(`Essence: ${reason}`, "warning");
				return;
			}
			q.finish(attempt ?? w, attempt ? "attempted" : "ready", reason);
		}
	}
	async menu(ctx: ExtensionContext, saved: Consent, engine: Description): Promise<void> {
		const epoch = this.#epoch;
		if (saved.mode !== "fresh" || !available(engine)) {
			ctx.ui.notify("Essence: writable native store and synthesis/proposal/history v1 required.", "warning");
			return;
		}
		const a = this.#active;
		const current = a && a.grant.revision === (saved.learning && saved.learning.revision) ? a : undefined;
		const choices = current
			? [
					"Preview next range",
					current.queue.active(current.grant.revision) ? "Pause" : "Resume",
					"Cancel queued ranges",
					"Retry failed or interrupted range",
					"Change learning consent",
					"Turn learning off",
					"Back",
				]
			: ["Enable learning", "Back"];
		const status = current
			? current.queue
					.counts(current.grant.revision)
					.map(row => `${row.state}${row.reason ? ` (${row.reason})` : ""}: ${row.count}`)
					.join(" · ")
			: "off";
		const action = await ctx.ui.select(`Learning: ${status || "no queued ranges"}`, choices);
		if (action === "Enable learning" || action === "Change learning consent") {
			const models = ctx.modelRegistry
				.getAvailable()
				.filter(m => supportsSynthesisModel(m) && commandFree(ctx.modelRegistry, m.provider));
			if (!models.length) {
				ctx.ui.notify("No supported authenticated tool-free provider is available.", "warning");
				return;
			}
			const label = await ctx.ui.select(
				"Which provider and model may receive a session slice and store excerpts?",
				models.map(m => `${m.provider}/${m.id}`),
			);
			const m = models.find(m => `${m.provider}/${m.id}` === label);
			if (!m) return;
			const origin = new URL(m.baseUrl).origin;
			const policy = await ctx.ui.select("What happens to validated proposals?", [
				"Review first",
				"Apply automatically",
				"Cancel",
			]);
			if (policy !== "Review first" && policy !== "Apply automatically") return;
			const owners = await this.owners.choose(ctx.ui);
			if (!owners) return;
			if (
				!(await ctx.ui.confirm(
					"Enable learning?",
					`New visible conversation text and selected store excerpts will go to ${label} at ${m.baseUrl}. Past text will not be sent. ${policy}. Turning learning off cannot recall text already sent.`,
				))
			)
				return;
			const next: Consent = {
				...saved,
				learning: {
					revision: crypto.randomUUID(),
					provider: m.provider,
					id: m.id,
					origin,
					baseUrl: m.baseUrl,
					scope: saved.scope,
					storeId: storeIdentity(saved.path),
					policy: policy === "Review first" ? "review" : "automatic",
					owners,
				},
			};
			if (epoch !== this.#epoch) return;
			await this.profile.save(saved, next);
			if (epoch === this.#epoch) await this.start(ctx, next, engine);
			return;
		}
		if (action === "Turn learning off") {
			await this.profile.save(saved, { ...saved, learning: false });
			this.stop();
			return;
		}
		if (!current || epoch !== this.#epoch || !action || action === "Back") return;
		const { grant, queue } = current;
		if (action === "Preview next range") {
			const w = queue.next(grant.revision);
			if (w) await this.#process(current, w, true);
			return;
		}
		if (
			action === "Retry failed or interrupted range" &&
			!(await ctx.ui.confirm(
				"Retry one range?",
				"An interrupted request may already have reached the provider. Retry checks the companion before sending again.",
			))
		)
			return;
		await withFileLock(this.profile.file, async () => {
			if (!sameGrant(this.profile.read(), current.store, grant)) return;
			if (action === "Pause" || action === "Resume") queue.pause(grant.revision, action === "Pause");
			else if (action === "Cancel queued ranges") queue.cancel(grant.revision);
			else if (action === "Retry failed or interrupted range") {
				const w = queue.list(grant.revision, "failed")[0] ?? queue.list(grant.revision, "attempted")[0];
				if (w) queue.retry(w);
			}
		});
		if (action === "Pause" || action === "Cancel queued ranges") {
			this.#previews.clear();
			current.abort.abort();
			current.abort = new AbortController();
		}
		current.floor = new SessionFloor(ctx.sessionManager, queue.captureGeneration(grant.revision));
		this.schedule();
	}
}
