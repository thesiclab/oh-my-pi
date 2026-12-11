import type { FetchImpl, Model, StreamOptions } from "../types";
import { getProxyForUrl } from "./proxy";

/** Preserved by the signer and compressor when they copy fetch init. Never sent as a header. */
export const privateChatBody = Symbol("private chat request body");

/** Installed only on the main Messages/Responses HTTP call, above signing and compression. */
export function privateChatFetch(
	base: FetchImpl,
	grant: StreamOptions["privateChat"],
	model: Model,
	baseUrl: string,
	target: string,
): FetchImpl {
	if (!grant) return base;
	return (input, init) => {
		const url = String(input instanceof Request ? input.url : input);
		if (url !== target && !(model.api === "anthropic-messages" && url === `${target}?beta=true`))
			return base(input, init);
		try {
			if (init?.method === "POST" && typeof init.body === "string") {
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
					body.model !== model.id ||
					!Array.isArray(body[field]) ||
					body.fallbacks?.length ||
					body.previous_response_id ||
					body.compaction
				) {
					grant.omit("this request permits a fallback or an unverified destination");
				} else {
					const text = grant.read(model.provider, body.model, baseUrl);
					if (text) {
						body[field].unshift({ role: "user", content: text });
						const bound: RequestInit & { [privateChatBody]: true } = {
							...init,
							redirect: "error",
							body: JSON.stringify(body),
							[privateChatBody]: true,
						};
						init = bound;
					}
				}
			}
		} catch {
			grant.omit("the private reference could not be prepared");
		}
		return base(input, init);
	};
}
