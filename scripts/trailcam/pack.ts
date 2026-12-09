import * as fs from "node:fs/promises";
import * as path from "node:path";
import upstream from "../../packages/coding-agent/package.json" with { type: "json" };
import { bundleDist, BUNDLE_RUNTIME_DEPENDENCIES } from "../../packages/coding-agent/scripts/bundle-dist";
import { isSemver, TRAILCAM_VERSION } from "../../packages/coding-agent/src/trailcam/version";
import { workspaces } from "../../package.json" with { type: "json" };

const root = path.resolve(import.meta.dir, "../..");
const packageDir = path.join(root, "dist/trailcam");
const repository = "https://github.com/thesiclab/trailcam";

if (!isSemver(TRAILCAM_VERSION) || TRAILCAM_VERSION.includes("-") || TRAILCAM_VERSION.includes("+")) {
	throw new Error("trailcam.version.json must contain a stable X.Y.Z version");
}

const upstreamDependencies: Record<string, string> = upstream.dependencies;
const catalog: Record<string, string> = workspaces.catalog;
const dependencies = Object.fromEntries(
	BUNDLE_RUNTIME_DEPENDENCIES.map(name => {
		const spec = upstreamDependencies[name] === "catalog:" ? catalog[name] : upstreamDependencies[name];
		if (!spec || spec.startsWith("workspace:")) throw new Error(`Missing npm version for ${name}`);
		return [name, spec];
	}),
);

await fs.rm(packageDir, { recursive: true, force: true });
await bundleDist(path.join(packageDir, "dist"));
const bin = "dist/cli.js";
const cli = path.join(packageDir, bin);
await fs.chmod(cli, 0o755);
await Promise.all([
	Bun.write(
		path.join(packageDir, "package.json"),
		`${JSON.stringify(
			{
				name: "trailcam",
				version: TRAILCAM_VERSION,
				description: "Trailcam CLI",
				type: "module",
				bin: { trailcam: bin },
				files: ["dist", "NOTICE.md", "CLI-LICENSE", "NATIVES-LICENSE", "*-THIRD-PARTY-NOTICES.txt"],
				license: upstream.license,
				author: upstream.author,
				contributors: upstream.contributors,
				repository: { type: "git", url: repository },
				homepage: repository,
				bugs: { url: repository },
				engines: upstream.engines,
				dependencies,
			},
			null,
			2,
		)}\n`,
	),
	...[
		["LICENSE", "LICENSE"],
		["NOTICE.md", "NOTICE.md"],
		["packages/coding-agent/LICENSE", "CLI-LICENSE"],
		["packages/natives/LICENSE", "NATIVES-LICENSE"],
		["packages/coding-agent/THIRD-PARTY-NOTICES.txt", "CLI-THIRD-PARTY-NOTICES.txt"],
		["packages/natives/THIRD-PARTY-NOTICES.txt", "NATIVES-THIRD-PARTY-NOTICES.txt"],
	].map(([source, dest]) => fs.copyFile(path.join(root, source), path.join(packageDir, dest))),
]);
