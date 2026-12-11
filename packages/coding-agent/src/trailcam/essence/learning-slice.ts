import { parseTextSignature } from "@oh-my-pi/pi-ai/providers/openai-shared";
import type { SessionEntry } from "../../session/session-entries";

/** E4 contract v1 limits apply to compact UTF-8 JSON, not JS code units or tokens. */
const MAX_MESSAGES = 128;
const MAX_MESSAGES_BYTES = 24_576;
const MAX_TEXT_BYTES = 16_384;

export interface LearningMessage {
	role: "user" | "assistant";
	text: string;
}

export interface LearningInterval {
	start: number;
	end: number;
	firstId: string;
	lastId: string;
}

/** Determine range endpoints at shutdown without assembling the slice or opening attachments. */
export function eligible(entry: SessionEntry): boolean {
	if (entry.type !== "message") return false;
	const m = entry.message;
	if (m.role === "user") {
		if (m.attribution !== "user" || m.synthetic || m.parentIrc) return false;
		if (m.richText)
			return m.richText.some(p => (typeof p === "string" ? /\S/.test(p) : p.type === "md" && /\S/.test(p.data)));
		return typeof m.content === "string"
			? /\S/.test(m.content)
			: m.content.some(p => p.type === "text" && /\S/.test(p.text));
	}
	return (
		m.role === "assistant" &&
		m.stopReason === "stop" &&
		m.content.some(p => {
			if (p.type !== "text" || !/\S/.test(p.text)) return false;
			const phase = parseTextSignature(p.textSignature)?.phase;
			return !phase || phase === "final_answer";
		})
	);
}

/** Read the local journal's display fields; never reuse prompt expansion or provider replay. */
export function visibleMessage(entry: SessionEntry): LearningMessage | undefined {
	if (entry.type !== "message") return;
	const m = entry.message;
	if (m.role === "user") {
		if (m.attribution !== "user" || m.synthetic || m.parentIrc) return;
		// In a structured prompt, content can be the model projection of a paste, file, or secret chip.
		const text = m.richText
			? m.richText.map(p => (typeof p === "string" ? p : p.type === "md" ? p.data : " ")).join("")
			: typeof m.content === "string"
				? m.content
				: m.content
						.filter(p => p.type === "text")
						.map(p => p.text)
						.join("\n");
		if (text.trim()) return { role: "user", text };
	} else if (m.role === "assistant" && m.stopReason === "stop") {
		const parts: string[] = [];
		for (const p of m.content) {
			if (p.type !== "text") continue;
			const phase = parseTextSignature(p.textSignature)?.phase;
			if (!phase || phase === "final_answer") parts.push(p.text);
		}
		const text = parts.join("\n");
		if (text.trim()) return { role: "assistant", text };
	}
}

export type LearningSlice = LearningInterval & ({ messages: LearningMessage[] } | { reason: "message_too_large" });

/** Split an already-authorized inclusive branch interval at whole-message boundaries. An oversized entry is
 * reported by itself so it cannot make later entries disappear, or be transmitted under a different range ID. */
export function* learningSlices(
	branch: readonly SessionEntry[],
	from: number,
	through: number,
): Generator<LearningSlice> {
	let messages: LearningMessage[] = [];
	let size = 2; // []
	let start = 0;
	let end = 0;
	function interval(start: number, end: number): LearningInterval {
		return { start, end, firstId: branch[start].id, lastId: branch[end].id };
	}
	for (let i = from; i <= through; i++) {
		const message = visibleMessage(branch[i]);
		if (!message) continue;
		const oversize = Buffer.byteLength(message.text) > MAX_TEXT_BYTES;
		const bytes = oversize ? 0 : Buffer.byteLength(JSON.stringify(message));
		if (messages.length && (oversize || messages.length === MAX_MESSAGES || size + 1 + bytes > MAX_MESSAGES_BYTES)) {
			yield { ...interval(start, end), messages };
			messages = [];
			size = 2;
		}
		if (oversize || bytes + 2 > MAX_MESSAGES_BYTES) {
			yield { ...interval(i, i), reason: "message_too_large" };
			continue;
		}
		if (!messages.length) start = i;
		end = i;
		size += bytes + (messages.length ? 1 : 0);
		messages.push(message);
	}
	if (messages.length) yield { ...interval(start, end), messages };
}
