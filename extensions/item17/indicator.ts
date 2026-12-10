import type { ExtensionUIContext } from "@oh-my-pi/pi-coding-agent";

// approve_touch.compose publishes the oldest request (or a folded window) and a heartbeat.
interface Reading {
	status: string;
	question?: { key: string; title: string; page: string };
}

const quiet = { status: "Item 17: approval state unavailable" };
const requestId = /^q\d{14}-[0-9a-f]{8}$/;

export function reading(data: unknown, origin: string, now: number): Reading {
	if (!data || typeof data !== "object") return quiet;
	const d = data as Record<string, unknown>;
	if (d.v !== 1 || typeof d.at !== "number" || !Number.isSafeInteger(d.at) || d.at > now || now - d.at > 60)
		return quiet;
	if (typeof d.text !== "string" || !d.text || d.text.length > 240 || /\p{C}|\p{Zl}|\p{Zp}/u.test(d.text))
		return quiet;
	if (d.state === "green") return { status: `Item 17: ${d.text}` };
	if (d.state !== "red" || (d.touch !== "desk" && d.touch !== "page")) return quiet;
	if (d.request !== null && (typeof d.request !== "string" || !requestId.test(d.request))) return quiet;
	const page = d.request === null ? `${origin}/` : `${origin}/r/${d.request}`;
	const title = `${d.text} — ${d.touch === "desk" ? "touch the desk key or review on the approval page" : "review on the approval page"}`;
	return {
		status: `Item 17: ${title}`,
		question: { key: JSON.stringify([d.request, d.since, d.text, d.touch, d.waiting]), title, page },
	};
}

// Keep observing while the dialog is up. Never leave an actionable prompt for a request
// the operator already handled elsewhere, or use a local answer as proof of a touch.
export function monitor(
	indicator: string,
	origin: string,
	ui: ExtensionUIContext,
	open: (url: string) => Promise<void>,
): () => void {
	let stopped = false;
	let timer: NodeJS.Timeout | undefined;
	let dialog: AbortController | undefined;
	let previous: string | undefined;
	let status: string | undefined;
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
						if (!controller.signal.aborted && answer === review) await open(q.page);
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
		ui.setStatus("item17", undefined);
	};
}
