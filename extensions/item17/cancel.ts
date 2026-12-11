import { connect } from "node:net";
import type { ExtensionUIContext } from "@oh-my-pi/pi-coding-agent";
import { isRecord, requestIdPattern } from "./api";
import type { Queue } from "./indicator";

type Select = NonNullable<ExtensionUIContext["selectLocal"]>;
type Notify = ExtensionUIContext["notify"];
type Door = (line: string, signal: AbortSignal) => Promise<unknown>;

const verb = /^gate-cancel(?:-all| q[0-9]{14}-[0-9a-f]{8})$/;
const keep = "Keep waiting";

/**
 * One line to the adapter's agent door, one JSON line back. The door is a Unix socket: the kernel names this
 * terminal's uid, so a job identity cannot use it. Only the two cancel verbs are sent from here.
 */
export async function agentDoor(path: string, line: string, signal: AbortSignal): Promise<unknown> {
  if (!verb.test(line)) throw new Error("Unsupported door verb");
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  deadline.throwIfAborted();
  const answer = Promise.withResolvers<string>();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const sock = connect({ path });
  const abort = () => sock.destroy(new Error("Door call aborted"));
  deadline.addEventListener("abort", abort, { once: true });
  let text = "";
  sock.on("connect", () => sock.write(`${line}\n`));
  sock.on("data", (chunk: Buffer) => {
    try {
      text += decoder.decode(chunk, { stream: true });
    } catch (error) {
      sock.destroy(error as Error);
      return;
    }
    const end = text.indexOf("\n");
    if (end >= 0) answer.resolve(text.slice(0, end));
    else if (text.length > 64 * 1024) sock.destroy(new Error("Oversize door answer"));
  });
  sock.on("error", answer.reject);
  sock.on("close", () => answer.reject(new Error("Door closed without an answer")));
  try {
    return JSON.parse(await answer.promise);
  } finally {
    deadline.removeEventListener("abort", abort);
    sock.destroy();
  }
}

/**
 * Cancel the selected waiting request, or all of them, after a local confirmation. A cancel only ends requests (the
 * requester sees them refused); it never approves anything, so no key is asked for. Nothing is retried.
 */
export async function cancelRequests(
  select: Select,
  notify: Notify,
  door: Door | undefined,
  origin: string,
  queue: Queue | undefined,
  target: string | undefined,
  all: boolean,
  signal: AbortSignal,
): Promise<void> {
  if (!queue || Date.now() / 1000 - queue.at > 60) {
    notify("Item 17: approval state unavailable. Nothing cancelled.", "warning");
    return;
  }
  const reviews = queue.reviews;
  if (!reviews.length) {
    notify("Item 17: nothing waits for approval.", "info");
    return;
  }
  if (!door) {
    notify(`Item 17: cancel from an enrolled device on the approval page: ${origin}/`, "info");
    return;
  }
  const one = all ? undefined : (reviews.find((r) => r.id === target) ?? reviews[0]);
  const allLabel = `Cancel all ${reviews.length} waiting`;
  const choices = [
    ...(one ? [`Cancel ${one.id} · ${one.who.slice(0, 40)} · ${one.operation.slice(0, 80)}`] : []),
    ...(!one || reviews.length > 1 ? [allLabel] : []),
    keep,
  ];
  const picked = await select(
    "Item 17 · Cancel waiting approval\nThe requester sees it refused at once and may ask again. Nothing is approved.",
    choices,
    { signal },
  );
  if (!picked || picked === keep || signal.aborted) return;
  const everything = picked === allLabel;
  const line = everything ? "gate-cancel-all" : `gate-cancel ${one!.id}`;
  let reply: unknown;
  try {
    // After dispatch the adapter can commit even if the selector closes; keep the receipt independent of it.
    reply = await door(line, AbortSignal.timeout(5000));
  } catch {
    notify("Item 17: cancel not confirmed. Check /approvals before trying again.", "warning");
    return;
  }
  if (isRecord(reply) && typeof reply.error === "string") {
    const reason = /^[a-z_]{1,40}/.exec(reply.error)?.[0] ?? "refused";
    notify(`Item 17: cancel refused (${reason}).`, "warning");
    return;
  }
  if (!isRecord(reply) || reply.v !== 1 || reply.ok !== true) {
    notify("Item 17: cancel not confirmed. Check /approvals before trying again.", "warning");
    return;
  }
  if (everything) {
    const ids = Array.isArray(reply.cancelled) ? reply.cancelled : undefined;
    if (!ids?.every((id) => typeof id === "string" && requestIdPattern.test(id))) {
      notify("Item 17: cancel not confirmed. Check /approvals before trying again.", "warning");
      return;
    }
    notify(`Item 17: cancelled ${ids.length} waiting request${ids.length === 1 ? "" : "s"}.`, "info");
    return;
  }
  if (reply.request !== one!.id || reply.state !== "refused") {
    notify("Item 17: cancel not confirmed. Check /approvals before trying again.", "warning");
    return;
  }
  notify(reply.already === true ? `Item 17: ${one!.id} no longer waits.` : `Item 17: cancelled ${one!.id}.`, "info");
}
