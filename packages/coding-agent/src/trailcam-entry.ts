import { enableTrailcam } from "./trailcam/policy";
import { runTrustCommand } from "./trailcam/trust-command";

if (Bun.isMainThread && process.argv[2] === "trust") {
	void runTrustCommand(process.argv.slice(3)).then(code => {
		process.exitCode = code;
	});
} else {
	enableTrailcam();
	// Keep the host entry synchronous for worker inbox setup, and do not load
	// the upstream CLI graph for local allowlist administration.
	require("./cli");
}
