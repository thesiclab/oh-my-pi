import { lstat } from "node:fs/promises";
import { createConnection } from "node:net";
import { dirname } from "node:path";

// Model / and /run, map the final directory and socket to a private test tree.
// A real runtime never runs this fixture or accepts a path from the project.
export function fixtureBadgeIO(path: string) {
	return {
		async inspect(name: string) {
			if (name === "/" || name === "/run")
				return { uid: 0, gid: 0, mode: 0o755, isDirectory: () => true, isSocket: () => false };
			if (name !== "/run/trailcam-credential-status" && name !== "/run/trailcam-credential-status/status.sock")
				throw Error("Unexpected endpoint");
			const st = await lstat(name.endsWith("/status.sock") ? path : dirname(path));
			return {
				uid: st.uid === process.getuid!() ? 0 : st.uid,
				gid: st.gid,
				mode: st.mode,
				isDirectory: () => st.isDirectory(),
				isSocket: () => st.isSocket(),
			};
		},
		connect: () => createConnection({ path }),
	};
}
