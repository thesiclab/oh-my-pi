import { expect, test } from "bun:test";
import { tag } from "../../../.trailcam/upstream.json" with { type: "json" };
import { version as upstreamVersion } from "../../../packages/coding-agent/package.json" with { type: "json" };
import { formatTrailcamVersion } from "../../../packages/coding-agent/src/trailcam/version";
import { version } from "../../../trailcam.version.json" with { type: "json" };

test("the release reports the upstream sync marker", () => {
	expect(formatTrailcamVersion()).toBe(`trailcam ${version} (oh-my-pi ${tag.slice(1)})`);
});

test("the recorded upstream version can differ from the workspace version", () => {
	expect(formatTrailcamVersion("v42.17.3-rc.1")).toBe(`trailcam ${version} (oh-my-pi 42.17.3-rc.1)`);
});

test("an unavailable or invalid upstream marker falls back to the upstream package", () => {
	expect(formatTrailcamVersion(null)).toBe(`trailcam ${version} (oh-my-pi ${upstreamVersion})`);
});
