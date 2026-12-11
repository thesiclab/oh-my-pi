import type { IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";

export type Tier = "free" | "window" | "touch";
export interface TierChange {
  v: 2;
  row: string;
  from: Tier;
  to: Tier;
}

export const requestIdPattern = /^q[0-9]{14}-[0-9a-f]{8}$/;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The terminal can read state or begin a request, never finish a ceremony. */
export async function operatorApi(
  origin: string,
  operation: "reviews" | "window/begin" | "tiers" | TierChange,
  signal: AbortSignal,
  address?: string,
): Promise<unknown> {
  const url = new URL(origin);
  if (url.protocol !== "https:" || url.origin !== origin)
    throw new Error("Invalid approval origin");
  const get = operation === "tiers";
  if (
    typeof operation === "string" &&
    !get &&
    operation !== "reviews" &&
    operation !== "window/begin"
  ) {
    throw new Error("Unsupported approval operation");
  }
  const route = typeof operation === "string" ? operation : "tier/begin";
  const body = get
    ? undefined
    : typeof operation === "string"
      ? "{}"
      : JSON.stringify({
          v: 2,
          row: operation.row,
          from: operation.from,
          to: operation.to,
        });
  const received = Promise.withResolvers<IncomingMessage>();
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  deadline.throwIfAborted();
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const req = httpsRequest(
    url,
    {
      hostname: address ?? hostname,
      servername: address ? hostname : undefined,
      rejectUnauthorized: true,
      path: `/api/${route}`,
      method: get ? "GET" : "POST",
      headers: {
        Host: url.host,
        ...(body === undefined
          ? {}
          : {
              Origin: origin,
              "Content-Type": "application/json",
              "Content-Length": Buffer.byteLength(body),
            }),
      },
      signal: deadline,
    },
    received.resolve,
  );
  req.on("error", received.reject);
  req.end(body);
  let res: IncomingMessage | undefined;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const maxBytes = 512 * 1024;
  let size = 0;
  let json = "";
  try {
    res = await received.promise;
    // The HTTPS client does not follow redirects. Only a complete 200 response is usable.
    if (res.statusCode !== 200) throw new Error("Approval service unavailable");
    if (Number(res.headers["content-length"]) > maxBytes)
      throw new Error("Oversize approval response");
    for await (const chunk of res) {
      size += chunk.byteLength;
      if (size > maxBytes) throw new Error("Oversize approval response");
      json += decoder.decode(chunk, { stream: true });
    }
    deadline.throwIfAborted();
    return JSON.parse(json + decoder.decode());
  } catch (error) {
    deadline.throwIfAborted();
    throw error;
  } finally {
    res?.destroy();
  }
}
