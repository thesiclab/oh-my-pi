import { expect, test } from "bun:test";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { agentDoor, cancelRequests } from "../../../../extensions/item17/cancel";
import type { Queue } from "../../../../extensions/item17/indicator";

const origin = "https://approval.example.org";
const first = {
	id: "q20261211093000-00000001",
	who: "job:publisher",
	operation: "POST /items/42",
	tier: "touch",
} as const;
const second = { ...first, id: "q20261211093100-00000002", who: "job:backup", operation: "rotate_archive" } as const;
const snapshot = (...reviews: Queue["reviews"]): Queue => ({
	at: Math.floor(Date.now() / 1000),
	window_until: null,
	reviews,
});

function harness(pick: (choices: string[]) => string | undefined, reply: (line: string) => unknown) {
	const notes: [string, string | undefined][] = [];
	const lines: string[] = [];
	const titles: string[][] = [];
	return {
		notes,
		lines,
		titles,
		select: async (_title: string, choices: unknown[]) => {
			titles.push(choices as string[]);
			return pick(choices as string[]);
		},
		notify: (message: string, type?: "info" | "warning" | "error") => void notes.push([message, type]),
		door: async (line: string) => {
			lines.push(line);
			return reply(line);
		},
	};
}

test("the review's request is offered first; only the confirmed choice is sent, once", async () => {
	const ok = (line: string) =>
		line === "gate-cancel-all"
			? { v: 1, ok: true, cancelled: [first.id, second.id] }
			: { v: 1, ok: true, request: second.id, state: "refused", already: false };
	const h = harness(c => c[0], ok);
	const run = (target: string | undefined, all = false, pick = h) =>
		cancelRequests(
			pick.select,
			pick.notify,
			pick.door,
			origin,
			snapshot(first, second),
			target,
			all,
			AbortSignal.timeout(2000),
		);
	await run(second.id);
	expect(h.titles[0]).toEqual([
		`Cancel ${second.id} · job:backup · rotate_archive`,
		"Cancel all 2 waiting",
		"Keep waiting",
	]);
	expect(h.lines).toEqual([`gate-cancel ${second.id}`]);
	expect(h.notes.at(-1)).toEqual([`Item 17: cancelled ${second.id}.`, "info"]);

	const keep = harness(c => c.at(-1), ok);
	await run(second.id, false, keep);
	expect(keep.lines).toEqual([]);

	const all = harness(c => c[0], ok);
	await run(undefined, true, all);
	expect(all.titles[0]).toEqual(["Cancel all 2 waiting", "Keep waiting"]);
	expect(all.lines).toEqual(["gate-cancel-all"]);
	expect(all.notes.at(-1)).toEqual(["Item 17: cancelled 2 waiting requests.", "info"]);
});

test("refusals, odd answers and an unreachable door are reported without a retry", async () => {
	const cases: [unknown, string][] = [
		[{ error: "busy: an approval of this request is being delivered" }, "Item 17: cancel refused (busy)."],
		[{ v: 1, ok: true, request: second.id, state: "refused", already: false }, "Item 17: cancel not confirmed."],
		[{ v: 1, ok: true, request: first.id, state: "refused", already: true }, `Item 17: ${first.id} no longer waits.`],
		[new Error("ECONNREFUSED"), "Item 17: cancel not confirmed."],
	];
	for (const [answer, note] of cases) {
		const h = harness(
			c => c[0],
			() => {
				if (answer instanceof Error) throw answer;
				return answer;
			},
		);
		await cancelRequests(
			h.select,
			h.notify,
			h.door,
			origin,
			snapshot(first),
			first.id,
			false,
			AbortSignal.timeout(2000),
		);
		expect(h.lines).toEqual([`gate-cancel ${first.id}`]);
		expect(h.notes.at(-1)?.[0]).toStartWith(note);
	}
	// stale state, nothing waiting, or no agent door: no selector and nothing sent
	for (const [queue, door, note] of [
		[{ ...snapshot(first), at: Math.floor(Date.now() / 1000) - 61 }, true, "approval state unavailable"],
		[snapshot(), true, "nothing waits"],
		[snapshot(first), false, `${origin}/`],
	] as const) {
		const h = harness(
			c => c[0],
			() => ({}),
		);
		await cancelRequests(
			h.select,
			h.notify,
			door ? h.door : undefined,
			origin,
			queue,
			undefined,
			false,
			AbortSignal.timeout(2000),
		);
		expect([h.titles, h.lines]).toEqual([[], []]);
		expect(h.notes.at(-1)?.[0]).toContain(note);
	}
});

test("the agent door client sends one cancel verb and reads one line", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "item17-door-"));
	const sock = path.join(dir, "agent.sock");
	const seen: string[] = [];
	const server = net.createServer(c => {
		c.once("data", d => {
			seen.push(d.toString());
			c.end(`${JSON.stringify({ already: false, ok: true, request: first.id, state: "refused", v: 1 })}\n`);
		});
	});
	const listening = Promise.withResolvers<void>();
	server.listen(sock, listening.resolve);
	await listening.promise;
	try {
		expect(await agentDoor(sock, `gate-cancel ${first.id}`, AbortSignal.timeout(2000))).toEqual({
			already: false,
			ok: true,
			request: first.id,
			state: "refused",
			v: 1,
		});
		expect(seen).toEqual([`gate-cancel ${first.id}\n`]);
		for (const line of ["gate-lock-up", `gate-cancel ${first.id}\ngate-lock-up`, "gate-cancel ../x"])
			await expect(agentDoor(sock, line, AbortSignal.timeout(2000))).rejects.toThrow("Unsupported door verb");
		expect(seen.length).toBe(1);
		await expect(
			agentDoor(path.join(dir, "missing.sock"), "gate-cancel-all", AbortSignal.timeout(2000)),
		).rejects.toThrow();
	} finally {
		server.close();
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
