import { request as httpsRequest } from "node:https";
import type { IncomingMessage } from "node:http";
import type { ExtensionUIContext } from "@oh-my-pi/pi-coding-agent";

interface Review {
  id: string;
  who: string;
  operation: string;
  tier: "window" | "touch";
}
export interface Queue {
  at: number;
  window_until: number | null;
  reviews: Review[];
}
const idPattern = /^q[0-9]{14}-[0-9a-f]{8}$/;
const now = () => Math.floor(Date.now() / 1000);
const unavailable = "Item 17: approval state unavailable";
const text = (v: unknown, max: number): v is string =>
  typeof v === "string" &&
  v.length > 0 &&
  v.length <= max &&
  !/[\p{C}\p{Zl}\p{Zp}]/u.test(v);
const record = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object";

/** Validate the whole snapshot before offering any actions; absence means resolved only on a complete reading. */
export function reading(data: unknown, time = now()): Queue | undefined {
  if (
    !record(data) ||
    data.v !== 1 ||
    data.ok !== true ||
    typeof data.at !== "number" ||
    !Number.isSafeInteger(data.at) ||
    data.at > time ||
    time - data.at > 60 ||
    !(data.window_until === null || Number.isSafeInteger(data.window_until)) ||
    !Array.isArray(data.reviews) ||
    data.reviews.length > 205
  )
    return;
  const ids = new Set<string>();
  for (const r of data.reviews) {
    if (
      !record(r) ||
      typeof r.id !== "string" ||
      !idPattern.test(r.id) ||
      ids.has(r.id) ||
      !text(r.who, 120) ||
      !text(r.operation, 1240) ||
      (r.tier !== "window" && r.tier !== "touch")
    )
      return;
    ids.add(r.id);
  }
  return data as unknown as Queue;
}

function windowText(q: Queue) {
  return q.window_until && q.window_until > now()
    ? `Window open until ${new Date(q.window_until * 1000).toLocaleTimeString()}.`
    : "Window closed.";
}
export function approvalsText(q: Queue | undefined, origin: string) {
  if (!q || now() - q.at > 60) return unavailable;
  return [
    `Item 17: ${q.reviews.length ? `${q.reviews.length} waiting` : "nothing waits for approval"}. ${windowText(q)}`,
    ...q.reviews.map(
      (r) =>
        `${r.who} · ${r.tier} · ${r.operation}\n${origin}/r/${r.id}${r.tier === "touch" ? "#touch" : ""}`,
    ),
  ].join("\n");
}

/** These are the only API calls the terminal can make: observe, or request (not grant) a window. */
export async function operatorApi(
  origin: string,
  path: "reviews" | "window/begin",
  signal: AbortSignal,
  address?: string,
): Promise<unknown> {
  const url = new URL(origin);
  const received = Promise.withResolvers<IncomingMessage>();
  const req = httpsRequest(
    url,
    {
      hostname: address ?? url.hostname,
      servername: address ? url.hostname : undefined,
      rejectUnauthorized: true,
      path: `/api/${path}`,
      method: "POST",
      headers: {
        Host: url.host,
        Origin: origin,
        "Content-Type": "application/json",
        "Content-Length": 2,
      },
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    },
    received.resolve,
  );
  req.on("error", received.reject);
  req.end("{}");
  const res = await received.promise;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0,
    body = "";
  try {
    if (res.statusCode !== 200) throw new Error("Approval service unavailable");
    for await (const value of res) {
      size += value.byteLength;
      if (size > 512 * 1024) throw new Error("Oversize approval response");
      body += decoder.decode(value, { stream: true });
    }
    return JSON.parse(body + decoder.decode());
  } finally {
    res.destroy();
  }
}

function sameReview(a: Review | undefined, b: Review) {
  return (
    a?.id === b.id &&
    a.who === b.who &&
    a.operation === b.operation &&
    a.tier === b.tier
  );
}
type UI = Pick<ExtensionUIContext, "reviewRequest" | "notify" | "setStatus">;
export class OperatorQueue {
  current?: Queue;
  #dialog?: { review: Review; controller: AbortController };
  #shown = new Map<string, Review>();
  #priority?: string;
  #status?: string;
  constructor(
    private origin: string,
    private ui: UI,
    private open: (url: string) => Promise<void>,
  ) {}
  prefer(id: string) {
    this.#priority = id;
    this.#shown.delete(id);
    if (this.current) this.update(this.current);
  }
  #cancel() {
    this.#dialog?.controller.abort();
    this.#dialog = undefined;
  }
  update(q?: Queue) {
    this.current = q;
    const reviews = q?.reviews;
    const nextStatus = q
      ? `Item 17: ${q.reviews.length} waiting · ${windowText(q)}`
      : unavailable;
    if (nextStatus !== this.#status)
      this.ui.setStatus("item17", (this.#status = nextStatus));
    const active = this.#dialog?.review;
    const priority =
      this.#priority && reviews?.find((r) => r.id === this.#priority);
    if (
      active &&
      (!reviews?.some((r) => sameReview(r, active)) ||
        (priority && active.id !== priority.id))
    )
      this.#cancel();
    if (!reviews) return;
    for (const r of reviews)
      if (!sameReview(this.#shown.get(r.id), r)) this.#shown.delete(r.id);
    for (const id of this.#shown.keys())
      if (!reviews.some((r) => r.id === id)) this.#shown.delete(id);
    if (priority) this.#priority = undefined;
    if (this.#dialog) return;
    const r = priority || reviews.find((x) => !this.#shown.has(x.id));
    if (!r || !this.ui.reviewRequest) return;
    const controller = new AbortController();
    this.#dialog = { review: r, controller };
    const tier = r.tier === "window" ? "Window" : "Touch";
    const how =
      r.tier === "window"
        ? "Approve this request on the operator page."
        : "Touch your key / approve on your phone. Confirm with your phone fingerprint or the YubiKey attached to the approval host.";
    const message = `Item 17 · ${tier} · Waiting\nRequested by: ${r.who}\nOperation: ${r.operation}\n${how}`;
    void this.ui
      .reviewRequest(
        message,
        r.tier === "window" ? "Approve" : "Open approval page",
        controller.signal,
      )
      .then((answer) => {
        if (
          controller.signal.aborted ||
          !this.current ||
          now() - this.current.at > 60
        )
          return;
        if (answer === "action" || answer === "deny") {
          const url = `${this.origin}/r/${r.id}${answer === "deny" ? "#deny" : r.tier === "touch" ? "#touch" : ""}`;
          this.ui.notify(`Confirm on your enrolled device: ${url}`, "info");
          void this.open(url).catch(() =>
            this.ui.notify(
              `No browser opened. Open this exact link on your enrolled device: ${url}`,
              "warning",
            ),
          );
        }
      })
      .catch(() => {
        if (!controller.signal.aborted)
          this.ui.notify(
            "Could not open the approval page. See /approvals.",
            "warning",
          );
      })
      .finally(() => {
        if (controller.signal.aborted) return;
        this.#shown.set(r.id, r);
        this.#dialog = undefined;
        this.update(this.current);
      });
  }
  stop() {
    this.#cancel();
    this.current = undefined;
    this.ui.setStatus("item17", undefined);
  }
}

export interface OperatorMonitor {
  queue: OperatorQueue;
  requestWindow(): Promise<void>;
  stop(): void;
}

export function monitor(
  origin: string,
  ui: UI,
  open: (url: string) => Promise<void>,
  api = operatorApi,
): OperatorMonitor {
  const queue = new OperatorQueue(origin, ui, open);
  const life = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  let starting = false;
  async function tick() {
    let q: Queue | undefined;
    try {
      q = reading(await api(origin, "reviews", life.signal));
    } catch {
      /* unavailable, never a decision */
    }
    if (life.signal.aborted) return;
    queue.update(q);
    timer = setTimeout(tick, 1000);
    timer.unref();
  }
  void tick();
  return {
    queue,
    async requestWindow() {
      if (starting || life.signal.aborted) return;
      if (
        queue.current?.window_until &&
        queue.current.window_until > now() &&
        now() - queue.current.at <= 60
      ) {
        ui.notify(windowText(queue.current), "info");
        return;
      }
      starting = true;
      try {
        const reply = await api(origin, "window/begin", life.signal);
        if (life.signal.aborted) return;
        if (
          !record(reply) ||
          reply.v !== 1 ||
          reply.ok !== true ||
          typeof reply.request !== "string" ||
          !idPattern.test(reply.request)
        )
          throw new Error();
        queue.prefer(reply.request);
        ui.notify(
          "Window requested. Confirm with your phone fingerprint or tap the desk YubiKey.",
          "info",
        );
      } catch {
        if (!life.signal.aborted)
          ui.notify(
            "Window request not confirmed. Check the approval page before trying again.",
            "warning",
          );
      } finally {
        starting = false;
      }
    },
    stop() {
      life.abort();
      clearTimeout(timer);
      queue.stop();
    },
  };
}
