import { execFile } from "node:child_process";

const refused = "Item 17 guard unavailable or returned an unsupported decision. Call blocked.";

/** Framework PreToolUse: an empty successful reply permits; a deny, broken guard,
 * unknown decision or timeout must not silently become permission to run. */
export async function runGuard(
	command: readonly string[],
	cwd: string,
	payload: object,
	signal: AbortSignal,
): Promise<string | undefined> {
	const done = Promise.withResolvers<string | undefined>();
	const child = execFile(
		command[0],
		command.slice(1),
		{ cwd, signal, timeout: 3500, killSignal: "SIGKILL", maxBuffer: 64 * 1024 },
		(error, stdout) => {
			if (error) return done.resolve(refused);
			if (!stdout.trim()) return done.resolve(undefined);
			try {
				const output = JSON.parse(stdout).hookSpecificOutput;
				if (output.hookEventName === "PreToolUse" && output.permissionDecision === "deny") {
					const reason = output.permissionDecisionReason;
					return done.resolve(
						typeof reason === "string" && reason && !/\p{C}/u.test(reason)
							? reason.slice(0, 512)
							: "Item 17 guard denied this call.",
					);
				}
			} catch {
				/* A malformed decision is not permission. */
			}
			done.resolve(refused);
		},
	);
	child.stdin?.on("error", () => done.resolve(refused));
	child.stdin?.end(`${JSON.stringify(payload)}\n`);
	return done.promise;
}
