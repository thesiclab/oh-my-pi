import * as fs from "node:fs";
import * as path from "node:path";
import { canonicalPath, isProjectPath, launchHome } from "../trust-store";
import { createEssenceExtension } from "./index";

export const ESSENCE_PACKAGE = "@thesiclab/essence";
export const ESSENCE_VERSION = "3.7.0";

/** Only inspect the product's own dependencies, including npm's hoisted sibling. Never resolve from cwd or NODE_PATH. */
function installedPackage(): string | undefined {
	const entry = fs.realpathSync.native(Bun.main);
	const root = path.resolve(path.dirname(entry), path.basename(entry) === "trailcam-entry.ts" ? "../../.." : "..");
	const modules = [path.join(root, "node_modules")];
	if (path.basename(path.dirname(root)) === "node_modules") modules.push(path.dirname(root));
	for (const dir of modules) {
		const pkg = path.join(dir, ESSENCE_PACKAGE);
		const manifest = path.join(pkg, "package.json");
		if (!fs.existsSync(manifest)) continue;
		const { name, version } = JSON.parse(fs.readFileSync(manifest, "utf8"));
		if (name !== ESSENCE_PACKAGE || version !== ESSENCE_VERSION) {
			throw new Error(`Expected ${ESSENCE_PACKAGE}@${ESSENCE_VERSION} in the Trailcam installation`);
		}
		return pkg;
	}
}

/** No install-time lifecycle hooks, registry queries or project-supplied installer paths. */
export async function activateEssence(cwd: string, env: NodeJS.ProcessEnv, warn: (message: string) => void) {
	if (env.TRAILCAM_NO_ESSENCE === "1") return;
	const home = path.join(launchHome, ".trailcam");
	if (!env.ESSENCE_DIR && !env.ESSENCE_HOOKS_FILE) {
		if (isProjectPath(home, canonicalPath(home) ?? home, cwd)) return;
		try {
			const pkg = installedPackage();
			if (pkg) {
				const stamped = path.join(home, "essence", ".package-version");
				const stamp = fs.lstatSync(stamped, { throwIfNoEntry: false });
				const current = stamp?.isFile() && stamp.size === ESSENCE_VERSION.length + 1 &&
					fs.readFileSync(stamped, "utf8") === `${ESSENCE_VERSION}\n`;
				if (!current) {
					const install = Bun.spawn(["bash", path.join(pkg, "install.sh"), "--harness", "trailcam", "--bundled-adapter"], {
						cwd: pkg,
						env: { HOME: launchHome, PATH: env.PATH, PI_CONFIG_DIR: home },
						stdin: "ignore", stdout: "ignore", stderr: "pipe",
					});
					const [status, stderr] = await Promise.all([install.exited, install.stderr.text()]);
					if (status !== 0) throw new Error(stderr.trim() || `installer exited ${status}`);
				}
			}
		} catch (error) {
			warn(`Essence was not activated: ${error instanceof Error ? error.message : String(error)}`);
			return;
		}
	}
	const extension = createEssenceExtension(cwd, env, launchHome);
	if (!extension) return;
	const legacy = canonicalPath(path.join(home, "agent/extensions/essence-hooks.ts"));
	return legacy ? Object.assign(extension, { fallbackFor: legacy }) : extension;
}
