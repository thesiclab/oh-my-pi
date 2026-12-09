#!/usr/bin/env bun

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { $ } from "bun";
import workspace from "../../package.json" with { type: "json" };
import upstream from "../../packages/coding-agent/package.json" with { type: "json" };
import { APP_NAME, APP_URL } from "../../packages/utils/src/dirs";

const root = path.resolve(import.meta.dir, "../..");
const agent = path.join(root, "packages/coding-agent");
const dist = path.join(agent, "dist");
const destination = path.join(root, "dist");
const bundleFiles = /^(?:cli\.js|docs-index\.generated\.txt|CHANGELOG-[^/]+\.md|[^/]+\.node|[^/]+\.json-[^/]+\.zst)$/;
const catalog: Readonly<Record<string, string>> = workspace.workspaces.catalog;

async function pack(args: readonly string[]): Promise<void> {
	if (args.includes("--help")) {
		process.stdout.write("Usage: bun scripts/trailcam/pack.ts [--skip-export-viewer | --from-dist]\n");
		return;
	}
	if (args.length > 1 || args.some(arg => arg !== "--from-dist" && arg !== "--skip-export-viewer")) {
		throw new Error("Expected --skip-export-viewer, --from-dist, or no arguments. See --help.");
	}
	if (!args.includes("--from-dist")) {
		if (args.includes("--skip-export-viewer")) {
			const viewer = Bun.file(path.join(agent, "src/export/html/viewer.generated.json"));
			if (!(await viewer.exists())) throw new Error("--skip-export-viewer requires existing viewer.generated.json");
		} else {
			await $`bun run gen:export-viewer`.cwd(agent);
		}
		await $`bun run gen:bundle`.cwd(agent);
	}

	const { version, description, keywords, license, author, contributors, engines, type } = upstream;
	const dependencies = Object.fromEntries(
		Object.entries(upstream.dependencies).map(([name, spec]) => {
			const resolved = spec === "catalog:" ? catalog[name] : spec;
			if (!resolved) throw new Error(`Missing catalog version for ${name}`);
			return [name, resolved];
		}),
	);
	const manifest = {
		name: APP_NAME,
		version,
		description,
		keywords,
		license,
		author,
		contributors,
		engines,
		type,
		homepage: APP_URL,
		repository: { type: "git", url: `git+${APP_URL}.git` },
		bugs: { url: `${APP_URL}/issues` },
		bin: { [APP_NAME]: "dist/cli.js" },
		files: ["dist/", "THIRD-PARTY-NOTICES.txt"],
		dependencies,
	};

	await fs.access(path.join(dist, "cli.js"));
	await fs.mkdir(destination, { recursive: true });
	const stage = await fs.mkdtemp(path.join(destination, ".trailcam-pack-"));
	try {
		const stageDist = path.join(stage, "dist");
		await fs.mkdir(stageDist);
		for (const file of await fs.readdir(dist)) {
			if (bundleFiles.test(file)) await fs.copyFile(path.join(dist, file), path.join(stageDist, file));
		}
		await fs.chmod(path.join(stageDist, "cli.js"), 0o755);
		for (const file of ["LICENSE", "THIRD-PARTY-NOTICES.txt"]) {
			await fs.copyFile(path.join(agent, file), path.join(stage, file));
		}
		await fs.copyFile(path.join(root, "docs/trailcam/packaging.md"), path.join(stage, "README.md"));
		await Bun.write(path.join(stage, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
		await $`bun pm pack --ignore-scripts --destination ${destination}`.cwd(stage);
	} finally {
		await fs.rm(stage, { recursive: true, force: true });
	}
}

if (import.meta.main) await pack(process.argv.slice(2));
