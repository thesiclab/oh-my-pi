import type { Api, FetchImpl, Model } from "@oh-my-pi/pi-ai";
import { getProviderHooks } from "@oh-my-pi/pi-ai/provider-hooks";
import { stream } from "@oh-my-pi/pi-ai/stream";
import { requestBodyText } from "@oh-my-pi/pi-ai/utils/request-body";
import { isRequestDebugEnabled } from "@oh-my-pi/pi-ai/utils/request-debug";
import { isRecord } from "@oh-my-pi/pi-utils";

/** Each of these built-in text adapters supports a per-call, HTTP-only transport with no agent harness. */
const HTTP_TEXT_APIS: Record<string, true> = {
	"openai-completions": true,
	"openai-responses": true,
	"openai-codex-responses": true,
	"anthropic-messages": true,
	"ollama-chat": true,
};
export function supportsSynthesisModel(model: Model<Api>): boolean {
	const url = URL.parse(model.baseUrl);
	if (
		!url ||
		url.username ||
		url.password ||
		url.search ||
		url.hash ||
		!(
			url.protocol === "https:" ||
			(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
		)
	)
		return false;
	return (
		Object.hasOwn(HTTP_TEXT_APIS, model.api) &&
		model.provider !== "gitlab-duo" &&
		!model.requiresGlyphTokenization &&
		!model.resolveHeaders &&
		!getProviderHooks(model.provider)?.stream &&
		!isRequestDebugEnabled()
	);
}
export interface LearningPayload {
	endpoint: string;
	body: string;
}
export type LearningResult = { kind: "preview"; payload: LearningPayload } | { kind: "output"; output: string };
export class SynthesisError extends Error {
	constructor(readonly code: "invalid_output" | "provider_failure" | "consent_changed" | "unavailable" | "conflict") {
		super(code);
	}
}
export interface LearningCall {
	provider: string;
	model: string;
	origin: string;
	system: string;
	prompt: string;
	signal: AbortSignal;
	/** Start the one POST inside the same admission lock used by consent changes; do not hold it for the response. */
	claim?: (send: () => Promise<Response>) => Promise<Response | false>;
	expected?: LearningPayload;
}

/** The HTTP adapter constructs the real wire body even for preview. A preview stops at the fetch boundary,
 * before a socket opens. Dispatch uses this same boundary, rejects redirects and permits at most one POST. */
export async function runSynthesis(model: Model<Api>, apiKey: string, call: LearningCall): Promise<LearningResult> {
	if (!supportsSynthesisModel(model) || model.provider !== call.provider || model.id !== call.model || !apiKey)
		throw new SynthesisError("unavailable");
	if (Buffer.byteLength(call.system) + Buffer.byteLength(call.prompt) > 65_536)
		throw new SynthesisError("unavailable");
	let prepared: unknown;
	try {
		prepared = JSON.parse(call.prompt);
	} catch {
		throw new SynthesisError("unavailable");
	}
	if (!isRecord(prepared) || typeof prepared.requestHash !== "string" || !/^[0-9a-f]{64}$/.test(prepared.requestHash))
		throw new SynthesisError("unavailable");
	const cancel = new AbortController();
	const signal = AbortSignal.any([call.signal, cancel.signal]);
	let payload: LearningPayload | undefined;
	let refused: SynthesisError | undefined;
	function refuse(code: SynthesisError["code"]): never {
		refused = new SynthesisError(code);
		cancel.abort();
		throw refused;
	}
	const gate: FetchImpl = async (input, init) => {
		signal.throwIfAborted();
		const url = new URL(input instanceof Request ? input.url : String(input));
		if (
			payload ||
			url.origin !== call.origin ||
			url.username ||
			url.password ||
			url.search ||
			url.hash ||
			!(
				url.protocol === "https:" ||
				(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
			) ||
			(init?.method ?? (input instanceof Request ? input.method : "GET")) !== "POST"
		)
			refuse("unavailable");
		const body = requestBodyText(init) ?? (input instanceof Request ? await input.clone().text() : undefined);
		if (!body || Buffer.byteLength(body) > 512 * 1024) refuse("unavailable");
		if (/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(body)) refuse("unavailable");
		const value: unknown = JSON.parse(body);
		if (
			!isRecord(value) ||
			(value.tools !== undefined && (!Array.isArray(value.tools) || value.tools.length)) ||
			value.functions !== undefined ||
			value.mcp_servers !== undefined ||
			value.web_search_options !== undefined ||
			value.plugins !== undefined ||
			value.fallbacks !== undefined
		)
			refuse("unavailable");
		payload = { endpoint: url.href, body };
		if (!call.claim) {
			cancel.abort();
			throw new SynthesisError("consent_changed");
		}
		if (call.expected && (call.expected.endpoint !== payload.endpoint || call.expected.body !== body))
			refuse("conflict");
		signal.throwIfAborted();
		const response = await call.claim(() => {
			signal.throwIfAborted();
			return fetch(input, { ...init, redirect: "error" });
		});
		if (!response) refuse("consent_changed");
		return response;
	};
	try {
		const response = stream(
			model.api === "openai-codex-responses" || model.api === "openai-responses"
				? { ...model, preferWebsockets: false }
				: model,
			{
				systemPrompt: [call.system],
				messages: [{ role: "user", content: call.prompt, timestamp: 0 }],
				tools: [],
			},
			{
				apiKey,
				fetch: gate,
				signal,
				preferWebsockets: false,
				codexSseMaxAttempts: 1,
				maxHttpAttempts: 1,
				acceptEmptyResponse: true,
				loopGuard: { enabled: false },
				maxTokens: 8192,
				disableReasoning: true,
				toolChoice: "none",
				cacheRetention: "none",
				beforeDispatch() {
					if (!supportsSynthesisModel(model)) refuse("unavailable");
				},
			},
		);
		let bytes = 0;
		for await (const e of response) {
			if (!call.claim && payload) return { kind: "preview", payload };
			if (e.type === "error") throw refused ?? new SynthesisError("provider_failure");
			if (e.type === "thinking_delta" || e.type === "text_delta") bytes += Buffer.byteLength(e.delta);
			if (bytes > 32_768 || e.type.startsWith("toolcall_") || e.type === "image_end") refuse("invalid_output");
			if (e.type !== "done") continue;
			if (
				!payload ||
				!call.claim ||
				e.reason !== "stop" ||
				e.message.content.some(p => p.type !== "text" && p.type !== "thinking" && p.type !== "redactedThinking")
			)
				refuse("invalid_output");
			const output = e.message.content
				.filter(p => p.type === "text")
				.map(p => p.text)
				.join("");
			if (Buffer.byteLength(output) > 32_768) refuse("invalid_output");
			let parsed: unknown;
			try {
				parsed = JSON.parse(output);
			} catch {
				refuse("invalid_output");
			}
			if (
				!isRecord(parsed) ||
				parsed.schemaVersion !== 1 ||
				parsed.requestHash !== prepared.requestHash ||
				!Array.isArray(parsed.edits) ||
				Object.keys(parsed).length !== 3
			)
				refuse("invalid_output");
			return { kind: "output", output };
		}
	} catch (err) {
		if (!call.claim && payload && !refused) return { kind: "preview", payload };
		throw refused ?? (err instanceof SynthesisError ? err : new SynthesisError("provider_failure"));
	} finally {
		cancel.abort();
	}
	if (!call.claim && payload) return { kind: "preview", payload };
	throw new SynthesisError("provider_failure");
}
