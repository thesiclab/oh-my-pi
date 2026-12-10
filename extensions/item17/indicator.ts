import type { ExtensionUIContext } from "@oh-my-pi/pi-coding-agent";

// approve_touch.compose publishes the oldest request (or a folded window) and a heartbeat.
interface Reading {
	status: string;
	question?: { key: string; title: string; page: string };
	/** Fresh readings only: what /approvals lists. */
	queue?: Queue;
}

export interface Queue {
	/** Requests waiting on the operator (the oldest plus `more`); 0 when green. */
	count: number;
	/** Text of the oldest request, or the window state when nothing waits. */
	text: string;
	/** Approval page for the oldest request (the home page for a folded window). */
	page?: string;
	/** Request ids the touch service lists, each with its own page. */
	waiting: { id: string; page: string }[];
	/** Epoch seconds the window closes, when it is open. */
	windowUntil?: number;
	/** The oldest request's id (absent for a folded window or when nothing waits). */
	request?: string;
	/** How the oldest request is approved. */
	touch?: "desk" | "page";
	/** Heartbeat of the reading; /approvals refuses a reading older than the freshness limit. */
	at: number;
	/** Waiting ids the touch service listed beyond the ones shown. */
	omitted: number;
}

/** A reading older than this is unknown, never current. */
export const FRESH_S = 60;
const SHOWN_MAX = 50;

const quiet = { status: "Item 17: approval state unavailable" };
const requestId = /^q\d{14}-[0-9a-f]{8}$/;

export function reading(data: unknown, origin: string, now: number): Reading {
	if (!data || typeof data !== "object") return quiet;
	const d = data as Record<string, unknown>;
	if (d.v !== 1 || typeof d.at !== "number" || !Number.isSafeInteger(d.at) || d.at > now || now - d.at > 60)
		return quiet;
	if (typeof d.text !== "string" || !d.text || d.text.length > 240 || /\p{C}|\p{Zl}|\p{Zp}/u.test(d.text))
		return quiet;
	// Malformed parts make the whole reading unknown: never a confident queue, window or action.
	if (d.window_until !== null && d.window_until !== undefined && !(typeof d.window_until === "number" && Number.isSafeInteger(d.window_until)))
		return quiet;
	const windowUntil = typeof d.window_until === "number" && d.window_until > now ? d.window_until : undefined;
	if (d.waiting !== undefined && !Array.isArray(d.waiting)) return quiet;
	const ids = (d.waiting ?? []) as unknown[];
	if (!ids.every(id => typeof id === "string" && requestId.test(id))) return quiet;
	if (d.request !== null && d.request !== undefined && (typeof d.request !== "string" || !requestId.test(d.request))) return quiet;
	const waiting = (ids as string[]).slice(0, SHOWN_MAX).map(id => ({ id, page: `${origin}/r/${id}` }));
	const omitted = Math.max(0, ids.length - SHOWN_MAX);
	if (d.state === "green")
		return { status: `Item 17: ${d.text}`, queue: { count: 0, text: d.text, waiting, windowUntil, at: d.at, omitted } };
	if (d.state !== "red" || (d.touch !== "desk" && d.touch !== "page")) return quiet;
	if (d.request === undefined) return quiet;
	const more = typeof d.more === "number" && Number.isSafeInteger(d.more) && d.more > 0 ? Math.min(d.more, 999) : 0;
	const count = 1 + more;
	const page = d.request === null ? `${origin}/` : `${origin}/r/${d.request}`;
	const title = `${d.text} — ${d.touch === "desk" ? "touch the desk key or review on the approval page" : "review on the approval page"}`;
	const window = windowUntil ? `window open until ${clock(windowUntil)}` : "window closed";
	return {
		status: `Item 17: ⏳ ${count} approval${count === 1 ? "" : "s"} waiting · ${window} · ${d.text}`,
		question: { key: JSON.stringify([d.request, d.since, d.text, d.touch, d.waiting]), title, page },
		queue: {
			count,
			text: d.text,
			page,
			waiting,
			windowUntil,
			request: d.request ?? undefined,
			touch: d.touch,
			at: d.at,
			omitted,
		},
	};
}

/** Local HH:MM, as the operator's own clock shows it. */
export function clock(epochSeconds: number): string {
	const t = new Date(epochSeconds * 1000);
	return `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
}

/** The /approvals text: every waiting request with its page, and the window state. */
export function approvalsText(queue: Queue | undefined, now = Math.floor(Date.now() / 1000)): string {
	if (!queue || now - queue.at > FRESH_S)
		return "Item 17: approval state unavailable (no fresh reading from the touch service).";
	const window = queue.windowUntil ? `Window open until ${clock(queue.windowUntil)}.` : "Window closed.";
	if (queue.count === 0) return `Item 17: nothing waits for approval. ${window}`;
	const lines = [`Item 17: ${queue.count} approval${queue.count === 1 ? "" : "s"} waiting. ${window}`];
	lines.push(`Oldest: ${queue.text}${queue.page ? ` — ${queue.page}` : ""}`);
	for (const w of queue.waiting) if (w.page !== queue.page) lines.push(`• ${w.id} — ${w.page}`);
	if (queue.omitted > 0) lines.push(`…and ${queue.omitted} more not listed here; see the approval page.`);
	lines.push(
		queue.touch === "desk"
			? "Approve on the approval page or with the desk key; Trailcam only shows requests."
			: "Approve on the approval page; Trailcam only shows requests.",
	);
	return lines.join("\n");
}

// Keep observing while the dialog is up. Never leave an actionable prompt for a request
// the operator already handled elsewhere, or use a local answer as proof of a touch.
export function monitor(
	indicator: string,
	origin: string,
	ui: ExtensionUIContext,
	open: (url: string) => Promise<void>,
	onQueue?: (queue: Queue | undefined) => void,
): () => void {
	let stopped = false;
	let timer: NodeJS.Timeout | undefined;
	let dialog: AbortController | undefined;
	let previous: string | undefined;
	let status: string | undefined;
	let lastFresh = 0;
	async function tick() {
		let next: Reading = quiet;
		try {
			const bytes = await Bun.file(indicator).slice(0, 8193).arrayBuffer();
			if (bytes.byteLength <= 8192)
				next = reading(JSON.parse(new TextDecoder().decode(bytes)), origin, Math.floor(Date.now() / 1000));
		} catch {
			/* Missing, unreadable and malformed are unknown, never an open window. */
		}
		if (stopped) return;
		if (next.queue) lastFresh = next.queue.at;
		onQueue?.(next.queue);
		if (next.status !== status) ui.setStatus("item17", (status = next.status));
		const q = next.question;
		if (q?.key !== previous) {
			dialog?.abort();
			previous = q?.key;
			if (q) {
				const controller = new AbortController();
				dialog = controller;
				const review = "Open approval page";
				void ui
					.select(`Item 17: ${q.title}`, ["Leave pending", review], { signal: controller.signal })
					.then(async answer => {
						if (controller.signal.aborted || answer !== review) return;
						// The answer can come long after the reading: act only on a request still current and fresh.
						if (previous !== q.key || Math.floor(Date.now() / 1000) - lastFresh > FRESH_S) {
							ui.notify("Item 17: that request changed or the approval state went stale; check /approvals.", "warning");
							return;
						}
						await open(q.page);
					})
					.catch(() => {
						if (!controller.signal.aborted) ui.notify(`Review Item 17 at ${q.page}`, "warning");
					});
			}
		}
		timer = setTimeout(tick, 1000);
		timer.unref();
	}
	void tick();
	return () => {
		stopped = true;
		clearTimeout(timer);
		dialog?.abort();
		onQueue?.(undefined);
		ui.setStatus("item17", undefined);
	};
}
