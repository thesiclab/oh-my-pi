import type { FetchImpl, Model, StreamOptions } from "../types";
import { getProxyForUrl } from "./proxy";
import { privateChatBody, usesDefaultTransport } from "./transport-fetch";

/** Installed only on the main Messages/Responses HTTP call, above signing and compression. */
export function privateChatFetch(
	base: FetchImpl,
	grant: StreamOptions["privateChat"],
	model: Model,
	baseUrl: string,
	target: string,
	transport: FetchImpl | undefined,
): FetchImpl {
	if (!grant) return base;
	if (!usesDefaultTransport(transport)) {
		grant.omit("the custom HTTP transport destination cannot be verified");
		return base;
	}
	return (input, init) => {
		const url = String(input instanceof Request ? input.url : input);
		if (url !== target && !(model.api === "anthropic-messages" && url === `${target}?beta=true`))
			return base(input, init);
		try {
			if (init?.method === "POST" && typeof init.body === "string") {
				const destination = new URL(url);
				const host = new Headers(init.headers).get("host");
				const loopback =
					destination.hostname === "localhost" ||
					destination.hostname === "[::1]" ||
					/^127(?:\.\d{1,3}){3}$/.test(destination.hostname);
				if (
					(destination.protocol !== "https:" && !(destination.protocol === "http:" && loopback)) ||
					(host !== null && host.toLowerCase() !== destination.host)
				) {
					grant.omit("the transport authority cannot be verified");
					return base(input, init);
				}
				if (
					("unix" in init && init.unix) ||
					(url.startsWith("http:") &&
						(("proxy" in init && init.proxy) || getProxyForUrl(model.provider, new URL(url))))
				) {
					grant.omit("the proxy destination cannot be verified");
					return base(input, init);
				}
				const body = JSON.parse(init.body);
				const field = model.api === "anthropic-messages" ? "messages" : "input";
				if (
					body.model !== (model.requestModelId ?? model.id) ||
					!Array.isArray(body[field]) ||
					body.fallbacks?.length ||
					body.previous_response_id ||
					body.compaction
				) {
					grant.omit("this request permits a fallback or an unverified destination");
				} else {
					const text = grant.read(model.provider, model.id, baseUrl, body.model);
					if (text) {
						body[field].unshift({ role: "user", content: text });
						const bound: RequestInit & { [privateChatBody]: true } = {
							...init,
							redirect: "manual",
							body: JSON.stringify(body),
							[privateChatBody]: true,
						};
						return base(input, bound).then(response => {
							if (![301, 302, 303, 307, 308].includes(response.status) || !response.headers.has("location"))
								return response;
							grant.omit("the chat endpoint redirected");
							void response.body?.cancel();
							// Retry the original, reference-free request; the transport keeps its normal redirect and credential policy.
							return base(input, init);
						});
					}
				}
			}
		} catch {
			grant.omit("the private reference could not be prepared");
		}
		return base(input, init);
	};
}
