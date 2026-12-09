import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { parseArgs } from "node:util";

const EXAMPLE = "packages/coding-agent/examples/extensions/with-deps";
const SDK = "sdk/rust/omp-rpc";
const CRATES_IO = "registry+https://github.com/rust-lang/crates.io-index";
const REPORT = "docs/trailcam/licenses.md";
const NOTICES = "THIRD-PARTY-NOTICES";

type Ecosystem = "npm" | "Rust";
type Row = {
	ecosystem: Ecosystem;
	name: string;
	version: string;
	source: string;
	license?: string;
	dir?: string;
	licenseFile?: string;
	evidence: string;
};
type Decision = Pick<Row, "ecosystem" | "name" | "version" | "source"> & { license: string; reason: string };
type Result = Row & { allowed: boolean; reason: string };
type Manifest = { name: string; version: string; license?: unknown };
type BunLock = {
	lockfileVersion: number;
	packages: Record<string, [string, string?]>;
	patchedDependencies?: Record<string, string>;
};
type Crate = { name: string; version: string; source?: string | null };
type CargoPackage = Crate & { license?: string | null; license_file?: string | null; manifest_path: string };
type CargoToml = {
	package?: {
		name: string;
		version: string | { workspace: true };
		license?: string | { workspace: true };
		"license-file"?: string;
	};
	workspace?: { members?: string[]; package?: { version: string; license?: string } };
};
type LicensePolicy = { allow: string[]; exceptions?: { crate: string; allow: string[] }[] };

function missing(error: unknown): boolean {
	return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function toml<T>(file: string): Promise<T> {
	return Bun.TOML.parse(await Bun.file(file).text()) as T;
}

async function npmManifest(dir: string, name: string, version: string): Promise<Manifest | undefined> {
	try {
		const manifest: Manifest = await Bun.file(path.join(dir, "package.json")).json();
		if (manifest.name === name && manifest.version === version) return manifest;
	} catch (error) {
		if (!missing(error)) throw error;
	}
}

async function names(dir: string): Promise<string[]> {
	try {
		return (await fs.readdir(dir)).sort();
	} catch (error) {
		if (!missing(error)) throw error;
		return [];
	}
}

function key(row: Pick<Row, "ecosystem" | "name" | "version" | "source">): string {
	return JSON.stringify([row.ecosystem, row.name, row.version, row.source]);
}

function licenseField(value: unknown): string | undefined {
	return typeof value === "string" ? value.trim() || undefined : undefined;
}

async function scanNpm(root: string): Promise<Row[]> {
	const cache =
		Bun.env.BUN_INSTALL_CACHE_DIR ||
		path.join(Bun.env.BUN_INSTALL || path.join(os.homedir(), ".bun"), "install/cache");
	const cacheListings = new Map<string, Promise<string[]>>();
	const packages = new Map<string, { row: Row; installed: Set<string>; canUseCache: boolean }>();
	for (const project of ["", "site", ".omp/tools"]) {
		const dir = path.join(root, project);
		const lock = Bun.JSON5.parse(await Bun.file(path.join(dir, "bun.lock")).text()) as BunLock;
		if (lock.lockfileVersion !== 1 && lock.lockfileVersion !== 2) {
			throw new Error(`Unsupported bun.lock version in ${dir}`);
		}
		for (const [slot, [resolution, tarball]] of Object.entries(lock.packages)) {
			const match = /^((?:@[^/]+\/)?[^@/]+)@(.+)$/.exec(resolution);
			if (!match) throw new Error(`Unrecognized Bun resolution: ${resolution}`);
			const [, name, version] = match;
			if (version.startsWith("workspace:")) {
				const workspace = path.join(dir, version.slice("workspace:".length));
				const manifest: Manifest = await Bun.file(path.join(workspace, "package.json")).json();
				if (manifest.name !== name || !manifest.version) throw new Error(`Invalid workspace manifest: ${workspace}`);
				const row: Row = {
					ecosystem: "npm",
					name,
					version: manifest.version,
					source: `workspace:${path.relative(root, workspace)}`,
					license: licenseField(manifest.license),
					dir: workspace,
					evidence: "workspace package.json",
				};
				packages.set(key(row), { row, installed: new Set(), canUseCache: false });
				continue;
			}
			const patched = lock.patchedDependencies?.[resolution];
			const source = tarball || (patched ? `patch:${project ? `${project}/` : ""}${patched}` : "npm registry");
			const row: Row = { ecosystem: "npm", name, version, source, evidence: "package.json unavailable" };
			const id = key(row);
			let entry = packages.get(id);
			if (!entry) {
				entry = { row, installed: new Set(), canUseCache: !tarball && !patched };
				packages.set(id, entry);
			}
			// A Bun lock slot is a chain of package names; a scope is part of its name.
			const chain = slot.match(/@[^/]+\/[^/]+|[^/]+/g) ?? [];
			entry.installed.add(path.join(dir, "node_modules", chain.join("/node_modules/")));
		}
	}
	const exampleDir = path.join(root, EXAMPLE);
	const exampleLock: { lockfileVersion: number; packages: Record<string, { version: string; license?: string }> } = await Bun.file(path.join(exampleDir, "package-lock.json")).json();
	if (exampleLock.lockfileVersion !== 3) throw new Error("Unsupported example package-lock.json version");
	for (const [slot, pkg] of Object.entries(exampleLock.packages)) {
		if (!slot) continue;
		const name = slot.slice(slot.lastIndexOf("node_modules/") + "node_modules/".length);
		const row: Row = { ecosystem: "npm", name, version: pkg.version, source: "npm registry", license: licenseField(pkg.license), evidence: "example package-lock.json" };
		const id = key(row);
		const entry = packages.get(id);
		if (entry) {
			entry.installed.add(path.join(exampleDir, slot));
			if (row.license) Object.assign(entry.row, { license: row.license, evidence: row.evidence });
		} else {
			packages.set(id, { row, installed: new Set([path.join(exampleDir, slot)]), canUseCache: true });
		}
	}
	return await Promise.all([...packages.values()].map(async ({ row, installed, canUseCache }) => {
		if (row.dir) return row;
		const { name, version } = row;
		for (const dir of installed) {
			const manifest = await npmManifest(dir, name, version);
			if (manifest) return { ...row, dir, license: licenseField(manifest.license), evidence: "installed package.json" };
		}
		if (canUseCache) {
			const parent = path.join(cache, path.dirname(name));
			let listing = cacheListings.get(parent);
			if (!listing) {
				listing = names(parent);
				cacheListings.set(parent, listing);
			}
			const prefix = `${path.basename(name)}@${version}@@@`;
			for (const file of await listing) {
				if (!file.startsWith(prefix)) continue;
				const dir = path.join(parent, file);
				const manifest = await npmManifest(dir, name, version);
				if (manifest) return { ...row, dir, license: licenseField(manifest.license), evidence: "Bun cache package.json" };
			}
		}
		return row;
	}));
}

function crateId(pkg: Crate): string {
	return JSON.stringify([pkg.name, pkg.version, pkg.source ?? null]);
}

async function scanCargo(root: string): Promise<{ rows: Row[]; errors: string[] }> {
	const errors: string[] = [];
	const rows = new Map<string, Row>();
	const metadata = new Map<string, CargoPackage>();
	const local = new Map<string, CargoPackage>();
	const registry = path.join(Bun.env.CARGO_HOME || path.join(os.homedir(), ".cargo"), "registry/src");
	const registryDirs = (await names(registry)).filter(name => name.startsWith("index.crates.io-") || name === "github.com-1ecc6299db9ec823");
	const locks: Crate[] = [];
	for (const project of ["", SDK]) {
		const dir = path.join(root, project);
		const args = ["cargo", "metadata", "--locked", "--offline", "--all-features", "--format-version", "1"];
		try {
			const child = Bun.spawn(args, { cwd: dir, stdout: "pipe", stderr: "pipe" });
			const [stdout, stderr, code] = await Promise.all([
				new Response(child.stdout).text(),
				new Response(child.stderr).text(),
				child.exited,
			]);
			if (code !== 0) throw new Error(stderr.trim() || `exit ${code}`);
			const result = JSON.parse(stdout) as { packages: CargoPackage[] };
			for (const pkg of result.packages) metadata.set(crateId(pkg), pkg);
		} catch (error) {
			errors.push(`cargo metadata (${project || "."}): ${error instanceof Error ? error.message : String(error)}`);
		}
		const lock = await toml<{ version: number; package?: Crate[] }>(path.join(dir, "Cargo.lock"));
		if (lock.version !== 4) throw new Error(`Unsupported Cargo.lock version in ${dir}`);
		if (lock.package) locks.push(...lock.package);
		const manifest = await toml<CargoToml>(path.join(dir, "Cargo.toml"));
		const workspace = manifest.workspace?.package;
		for (const member of [...(manifest.workspace?.members ?? []), ...(manifest.package ? ["."] : [])]) {
			const file = path.join(dir, member, "Cargo.toml");
			const pkg = (await toml<CargoToml>(file)).package;
			if (!pkg) throw new Error(`Missing [package] in ${file}`);
			const version = typeof pkg.version === "string" ? pkg.version : workspace?.version;
			if (!version) throw new Error(`Missing version in ${file}`);
			const license = typeof pkg.license === "string" ? pkg.license : pkg.license ? workspace?.license : undefined;
			const record = {
				name: pkg.name,
				version,
				license,
				license_file: licenseField(pkg["license-file"]),
				manifest_path: file,
			};
			local.set(crateId(record), record);
		}
	}
	for (const pkg of locks) {
		const id = crateId(pkg);
		if (rows.has(id)) continue;
		let manifest = metadata.get(id);
		let evidence = "cargo metadata";
		if (!manifest) {
			manifest = local.get(id);
			evidence = "workspace Cargo.toml";
		}
		if (!manifest && pkg.source === CRATES_IO) {
			// Some lockfile entries are not selected even by --all-features.
			for (const sourceDir of registryDirs) {
				const file = path.join(registry, sourceDir, `${pkg.name}-${pkg.version}`, "Cargo.toml");
				try {
					const data = (await toml<CargoToml>(file)).package;
					if (data?.name !== pkg.name || data.version !== pkg.version) continue;
					manifest = {
						...pkg,
						license: licenseField(data.license),
						license_file: licenseField(data["license-file"]),
						manifest_path: file,
					};
					evidence = "registry Cargo.toml";
					break;
				} catch (error) {
					if (!missing(error)) throw error;
				}
			}
		}
		const dir = manifest ? path.dirname(manifest.manifest_path) : undefined;
		rows.set(id, { ecosystem: "Rust", name: pkg.name, version: pkg.version, source: pkg.source ?? (dir ? `workspace:${path.relative(root, dir)}` : "workspace"), dir, license: licenseField(manifest?.license), licenseFile: manifest?.license_file ?? undefined, evidence: manifest ? evidence : "Cargo manifest unavailable" });
	}
	return { rows: [...rows.values()], errors };
}

// Parse completely before trusting any OR branch; conjunction binds more tightly.
function permits(license: string, allow: Set<string>, cargo: boolean): boolean {
	const input = cargo ? license.replace(/(?<=[\w.+-])\s*\/\s*(?=[\w.+-])/g, " OR ") : license;
	const tokens = input.match(/[^\s()]+|[()]/g) ?? [];
	let index = 0;
	function identifier(): string {
		const token = tokens[index++];
		if (!token || !/^[\w.-]+\+?$/.test(token) || /^(AND|OR|WITH)$/.test(token)) throw new Error("Invalid license identifier");
		return token;
	}
	function atom(): boolean {
		if (tokens[index] === "(") {
			++index;
			const allowed = expression("OR", () => expression("AND", atom));
			if (tokens[index++] !== ")") throw new Error("Missing closing parenthesis");
			return allowed;
		}
		let term = identifier();
		if (tokens[index] === "WITH") {
			++index;
			term += ` WITH ${identifier()}`;
		}
		return allow.has(term);
	}
	function expression(operator: "AND" | "OR", operand: () => boolean): boolean {
		let result = operand();
		while (tokens[index] === operator) {
			++index;
			const next = operand();
			result = operator === "AND" ? result && next : result || next;
		}
		return result;
	}
	try {
		return expression("OR", () => expression("AND", atom)) && index === tokens.length;
	} catch {
		return false;
	}
}

async function addNoticeEvidence(root: string, rows: Row[]): Promise<void> {
	const native = await Bun.file(path.join(root, "packages/natives/THIRD-PARTY-NOTICES.txt")).text();
	const cli = await Bun.file(path.join(root, "packages/coding-agent/THIRD-PARTY-NOTICES.txt")).text();
	const rust = new Map<string, Set<string>>();
	for (const block of native.split("\nLicense: ").slice(1)) {
		const match = /^[^\n]+\(([^()\n]+)\)\nUsed by:\n([\s\S]*?)\n\nFull license text:/u.exec(block);
		if (!match) continue;
		for (const [, name, version] of match[2].matchAll(/^- (\S+) (\S+)/gm)) {
			const id = `${name}@${version}`;
			let licenses = rust.get(id);
			if (!licenses) rust.set(id, (licenses = new Set()));
			licenses.add(match[1]);
		}
	}
	const npm = new Map([...cli.matchAll(/^- (\S+) (\S+) — ([^\n]+)$/gm)].map(([, name, version, license]) => [`${name}@${version}`, license]));
	for (const row of rows) {
		if (row.dir || row.license) continue;
		const id = `${row.name}@${row.version}`;
		const licenses = row.source === CRATES_IO ? rust.get(id) : undefined;
		// Multiple Rust notice blocks may represent cumulative obligations, not alternatives.
		const license = licenses ? [...licenses].sort().join(" AND ") : row.source === "npm registry" ? npm.get(id) : undefined;
		if (license) Object.assign(row, { license, evidence: "upstream notices only; manifest unverified" });
	}
}

function evaluate(row: Row, policy: LicensePolicy, decisions: Map<string, Decision>): Result {
	const { license } = row;
	if (!license) return { ...row, allowed: false, reason: "Unknown license" };
	const allowed = new Set(policy.allow);
	if (permits(license, allowed, row.ecosystem === "Rust")) return { ...row, allowed: true, reason: "Allow list" };
	if (row.ecosystem === "Rust" && row.source === CRATES_IO) {
		const exception = policy.exceptions?.find(item => item.crate === `${row.name}@${row.version}`);
		if (exception && permits(license, new Set([...allowed, ...exception.allow]), true)) {
			return { ...row, allowed: true, reason: "Exact-version deny.toml exception" };
		}
	}
	const decision = decisions.get(key(row));
	if (decision?.license === license) return { ...row, allowed: true, reason: decision.reason };
	return { ...row, allowed: false, reason: "Needs Dan’s decision" };
}

function displayLicense(row: Row): string {
	return row.license ?? (row.licenseFile ? `Unknown (license file: ${row.licenseFile})` : "Unknown");
}

function renderReport(rows: Result[]): string {
	const cell = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll("|", "&#124;").replace(/\s+/g, " ");
	const lines = [
		"# Trailcam dependency licenses",
		"",
		"Generated by `bun scripts/trailcam/license-scan.ts --report`. See [scanner usage and policy](license-scan.md).",
		"Rows based only on upstream notices are provisional and do not satisfy the CI gate.",
		"",
	];
	for (const ecosystem of ["npm", "Rust"]) {
		const group = rows.filter(row => row.ecosystem === ecosystem);
		const flagged = group.filter(row => !row.allowed).length;
		lines.push(`- ${ecosystem}: ${group.length} packages, ${flagged} flagged (${group.filter(row => !row.license).length} unknown).`);
	}
	lines.push("", "| Ecosystem | Package | Version | License | Status | Source and evidence |", "| --- | --- | --- | --- | --- | --- |");
	for (const row of rows) {
		const columns = [row.ecosystem, row.name, row.version, displayLicense(row), row.allowed ? `allowed — ${row.reason}` : `flagged — ${row.reason}`, `${row.source}; ${row.evidence}`];
		lines.push(`| ${columns.map(cell).join(" | ")} |`);
	}
	return `${lines.join("\n")}\n`;
}

async function renderNotices(rows: Result[]): Promise<string> {
	const lines = ["Trailcam CLI — Third-Party Notices", "", "Inventory includes development and alternate-platform dependencies. See the product's existing component notices for vendored material and release-specific obligations."];
	for (const row of rows) {
		lines.push("", "-------------------------------------------------------------------------------", `${row.ecosystem}: ${row.name} ${row.version} (${row.source})`, `Declared license: ${displayLicense(row)}`, `Policy: ${row.reason}`);
		const files = new Set<string>();
		if (row.dir) {
			if (row.licenseFile) files.add(row.licenseFile);
			for (const file of await names(row.dir)) {
				if (/^(licen[cs]es?|copying|copyright|notices?|unlicense)(?:$|[._-])/i.test(file)) files.add(file);
			}
		}
		let included = false;
		for (const file of files) {
			if (!row.dir) break;
			const source = path.resolve(row.dir, file);
			if (path.relative(row.dir, source).split(path.sep)[0] === "..") throw new Error(`License file outside package: ${row.name}: ${file}`);
			if (!(await fs.lstat(source)).isFile()) continue;
			lines.push("", `--- ${file} ---`, (await Bun.file(source).text()).trimEnd());
			included = true;
		}
		if (!included) lines.push("No package license/notice text collected; verify against the source before distribution.");
	}
	return `${lines.join("\n")}\n`;
}

async function main(root: string): Promise<number> {
	const { values } = parseArgs({ options: { report: { type: "boolean" }, notices: { type: "boolean" } } });
	if (values.report && values.notices) throw new Error("Choose --report or --notices, not both");
	const { licenses: policy } = await toml<{ licenses: LicensePolicy }>(path.join(root, "deny.toml"));
	const { decision } = await toml<{ decision: Decision[] }>(path.join(root, "scripts/trailcam/license-decisions.toml"));
	const decisions = new Map<string, Decision>();
	for (const entry of decision) {
		const id = key(entry);
		if (
			(entry.ecosystem !== "npm" && entry.ecosystem !== "Rust") ||
			!entry.name?.trim() ||
			!entry.version?.trim() ||
			!entry.source?.trim() ||
			!entry.license?.trim() ||
			!entry.reason?.trim() ||
			decisions.has(id)
		) {
			throw new Error(`Invalid or duplicate license decision: ${id}`);
		}
		decisions.set(id, entry);
	}
	const [npm, cargo] = await Promise.all([scanNpm(root), scanCargo(root)]);
	const rows = [...npm, ...cargo.rows].sort((a, b) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);
	if (values.report) await addNoticeEvidence(root, rows);
	const results = rows.map(row => evaluate(row, policy, decisions));
	const flagged = results.filter(row => !row.allowed);
	if (values.report) await Bun.write(path.join(root, REPORT), renderReport(results));
	for (const error of cargo.errors) console.error(error);
	for (const row of flagged.slice(0, 20)) console.error(`${row.ecosystem} ${row.name}@${row.version}: ${displayLicense(row)} — ${row.reason}`);
	console.log(`Scanned ${npm.length} npm packages and ${cargo.rows.length} Rust crates; ${flagged.length} flagged (${flagged.filter(row => !row.license).length} unknown).`);
	if (flagged.length || cargo.errors.length) return 1;
	if (values.notices) await Bun.write(path.join(root, NOTICES), await renderNotices(results));
	return 0;
}

try {
	process.exitCode = await main(process.cwd());
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 2;
}
