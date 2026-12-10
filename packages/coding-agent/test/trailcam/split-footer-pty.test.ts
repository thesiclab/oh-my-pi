import { expect, test } from "bun:test";
import { once } from "node:events";
import { chmod } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { TempDir } from "@oh-my-pi/pi-utils";
import { KittyTerminal, loadModuleSync } from "kitty-vt-wasm";

const fixture = join(import.meta.dir, "../fixtures/split-footer-session.ts");
const wasm = loadModuleSync(Bun.resolveSync("kitty-vt-wasm/kitty-vt.wasm", import.meta.dir));

test.skipIf(process.platform !== "linux")("split panes stay put through working, tasks and credential changes on a real PTY", async () => {
	using tmp = TempDir.createSync("split-footer-pty-");
	let state = { mode: "locked" } as { mode: string; seconds_left?: number };
	const socket = createServer(client => client.end(JSON.stringify({ ...state, valid_for_ms: 3000 })));
	const listening = once(socket, "listening");
	socket.listen(tmp.join("badge.sock"));
	await listening;
	await chmod(tmp.join("badge.sock"), 0o660);
	const vt = KittyTerminal.createSync({ columns: 120, rows: 30, wasm, onEvent: () => {} });
	let changed = Promise.withResolvers<void>();
	const notify = () => { changed.resolve(); changed = Promise.withResolvers<void>(); };
	await using terminal = new Bun.Terminal({ cols: 120, rows: 30, data: (_pty, data) => { vt.write(data); notify(); } });
	const answers: unknown[] = [];
	const proc = Bun.spawn([process.execPath, "--no-env-file", fixture], {
		terminal, cwd: tmp.path(), ipc: answer => { answers.push(answer); notify(); },
		env: { HOME: tmp.path(), PATH: Bun.env.PATH, TERM: "xterm-256color", OMP_TUI_NATIVE: "0", PI_TUI_NATIVE: "0", HTTP_PROXY: "http://127.0.0.1:9", HTTPS_PROXY: "http://127.0.0.1:9" },
	});
	const screen = () => Array.from({ length: vt.rows }, (_, row) => vt.line(row).trimEnd());
	const rowOf = (s: string) => screen().findIndex(line => line.includes(s));
	async function until(ok: () => boolean) {
		const timeout = Promise.withResolvers<void>();
		const timer = setTimeout(timeout.resolve, 6000);
		const until = Date.now() + 6000;
		try {
			while (!ok()) {
				if (proc.exitCode !== null || Date.now() >= until) throw new Error(`PTY state not reached (exit ${proc.exitCode}):\n${screen().join("\n")}`);
				await Promise.race([changed.promise, proc.exited, timeout.promise]);
			}
		} finally { clearTimeout(timer); }
	}
	try {
		await until(() => answers.includes("ready") && rowOf("Result 34") >= 0 && rowOf("Credentials locked") >= 0);
		terminal.write("saved draft");
		await until(() => rowOf("saved draft") >= 0);
		// Read older chat while details follow the tail. A right-wheel event must not move chat.
		terminal.write("\x1b[<64;5;3M".repeat(32));
		await until(() => rowOf("Chat 0") >= 0);
		// Exclude the scrollbar thumb: recording a failed reply changes the document's length.
		const left = () => screen().slice(0, rowOf("F6 view")).map(line => line.slice(0, 59));
		const anchored = left();
		terminal.write("\x1b[<64;90;3M".repeat(400));
		await until(() => rowOf("Result 0") >= 0);
		expect(left()).toEqual(anchored);
		const layout = () => [rowOf("F6 view"), rowOf("saved draft"), rowOf("Result 0")];
		const before = layout();
		const footer = rowOf("Credentials locked");
		expect(footer).toBe(before[1]! + 1);
		expect(Bun.stringWidth(vt.line(footer).trimEnd())).toBe(120);
		expect(rowOf("Hook status")).toBe(footer);
		proc.send("busy");
		proc.send("tasks");
		await until(() => rowOf("Working") === footer && rowOf("TODO 0/12") === footer);
		expect(layout()).toEqual(before);
		expect(left()).toEqual(anchored);
		expect(rowOf("Checklist entry")).toBe(-1);
		state = { mode: "active", seconds_left: 65 };
		await until(() => rowOf("Sas Mode") === footer);
		expect(vt.line(footer).trimEnd()).toMatch(/Sas Mode .* left$/);
		expect(Bun.stringWidth(vt.line(footer).trimEnd())).toBe(120);
		expect(layout()).toEqual(before);
		proc.send("error");
		await until(() => rowOf("Error: Sample provider unavailable") === footer);
		expect(layout()).toEqual(before);
		proc.send("busy");
		await until(() => rowOf("Working") === footer);
		proc.send("cancel");
		proc.send("clear");
		await until(() => answers.includes("cancel") && rowOf("Working") === -1 && rowOf("TODO 0/12") === -1);
		expect(layout()).toEqual(before);
		expect(left()).toEqual(anchored);
		// Approval may take its own space. While it owns the keys, changing activity must not move it.
		proc.send("ask");
		await until(() => rowOf("Review fixture action") >= 0 && rowOf("Deny") >= 0);
		expect(rowOf("Approve")).toBeGreaterThan(-1);
		expect(rowOf("queued fixture steer")).toBeGreaterThan(-1);
		const dialog = [rowOf("Review fixture action"), rowOf("Deny"), ...layout()];
		proc.send("tasks");
		proc.send("busy");
		await until(() => rowOf("TODO 0/12") >= 0 && rowOf("Working") >= 0);
		expect([rowOf("Review fixture action"), rowOf("Deny"), ...layout()]).toEqual(dialog);
		terminal.write("\x1b");
		await until(() => answers.includes("deny") && rowOf("Review fixture action") === -1);
		expect(layout()).toEqual(before);
		// A resize changes the geometry once; subsequent transitions must not change it again.
		vt.resize(52, 18);
		terminal.resize(52, 18);
		process.kill(proc.pid, "SIGWINCH"); // A Bun PTY child need not own the foreground process group.
		await until(() => rowOf("saved draft") >= 0 && rowOf("Sas Mode") === 17);
		const narrowDraft = rowOf("saved draft");
		expect(rowOf("Working")).toBe(17);
		state = { mode: "locked" };
		proc.send("idle");
		await until(() => rowOf("Working") < 0 && rowOf("Credentials locked") === 17);
		expect(rowOf("saved draft")).toBe(narrowDraft);
		expect(Bun.stringWidth(vt.line(17).trimEnd())).toBe(52);
		state = { mode: "unverified" };
		await until(() => rowOf("Status unavailable") === 17);
		expect(rowOf("Credentials locked")).toBe(-1);
		expect(rowOf("Sas Mode")).toBe(-1);
		expect(rowOf("saved draft")).toBe(narrowDraft);
		proc.send("expand");
		terminal.write("\x1b[1;5F"); // Ctrl+End returns the chat reader to live output.
		await until(() => screen().some(line => line.includes("Checklist entry 11")));
		proc.send("stop");
		expect(await proc.exited).toBe(0);
	} finally {
		proc.kill();
		await proc.exited;
		socket.close();
		vt.dispose();
	}
}, 30_000);
