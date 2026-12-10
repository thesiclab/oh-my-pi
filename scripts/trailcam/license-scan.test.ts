import { expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";

const SOURCE = "registry+https://github.com/rust-lang/crates.io-index";
const entry = (name: string, version = "1.0.0") => [name, version] as const;
const consistent = { name: "regular", version: "1.0.0", source: SOURCE };
const uluru = { name: "uluru", version: "3.1.0", source: SOURCE };
function lock(...crates: { name: string; version: string; source?: string }[]): string {
	const packages = crates.map(({ name, version, source }) =>
		`[[package]]\nname = "${name}"\nversion = "${version}"${source ? `\nsource = "${source}"` : ""}`,
	);
	return `version = 4\n${packages.join("\n")}\n`;
}

async function fixture() {
	const root = await fs.mkdtemp(path.join(import.meta.dir, ".license-test-"));
	const write = (file: string, content: string) => Bun.write(path.join(root, file), content);
	const npm = (project: string, entries: Record<string, readonly [string, string]>) =>
		write(path.join(project, "bun.lock"), JSON.stringify({
			lockfileVersion: project === ".omp/tools" ? 2 : 1,
			packages: Object.fromEntries(Object.entries(entries).map(([slot, [name, version]]) => [slot, [`${name}@${version}`, "", {}, "sha512-fixture"]])),
		}));
	const manifest = (dir: string, name: string, license: string, version = "1.0.0") =>
		write(`${dir}/package.json`, JSON.stringify({ name, version, license }));
	const cargo = (exit: number) =>
		write(
			"bin/cargo",
			exit
				? "#!/bin/sh\necho 'registry cache unavailable' >&2\nexit 1\n"
				: '#!/bin/sh\ncase " $* " in *" --locked "*) ;; *) exit 42 ;; esac\ncase " $* " in *" --offline "*) cat metadata.json ;; *) exit 42 ;; esac\n',
		);
	await Promise.all([
		npm("", {}), npm("site", {}), npm(".omp/tools", {}),
		write("packages/coding-agent/examples/extensions/with-deps/package-lock.json", '{"lockfileVersion":3,"packages":{"":{}}}'),
		write("packages/coding-agent/THIRD-PARTY-NOTICES.txt", ""),
		write("packages/natives/THIRD-PARTY-NOTICES.txt", ""),
		write("Cargo.toml", "[workspace]\nmembers = []\n"),
		write("sdk/rust/omp-rpc/Cargo.toml", "[workspace]\nmembers = []\n"),
		write("Cargo.lock", lock()), write("sdk/rust/omp-rpc/Cargo.lock", lock()),
		write("metadata.json", '{"packages":[]}'),
		write("sdk/rust/omp-rpc/metadata.json", '{"packages":[]}'),
		write("scripts/trailcam/license-policy.toml", await Bun.file(path.join(import.meta.dir, "license-policy.toml")).text()),
		write("scripts/trailcam/license-decisions.toml", "decision = []\n"), cargo(0),
	]);
	await fs.chmod(path.join(root, "bin/cargo"), 0o755);
	return {
		root, write, npm, manifest, cargo,
		report: () => Bun.file(path.join(root, "docs/trailcam/licenses.json")).json(),
		async run(...args: string[]) {
			const child = Bun.spawn([process.execPath, path.join(import.meta.dir, "license-scan.ts"), ...args], {
				cwd: root,
				env: { ...process.env, PATH: `${path.join(root, "bin")}${path.delimiter}${process.env.PATH}`, BUN_INSTALL_CACHE_DIR: path.join(root, "bun-cache"), CARGO_HOME: path.join(root, "cargo-cache") },
				stdout: "pipe", stderr: "pipe",
			});
			const [, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
			return { code, stderr };
		},
		dispose: () => fs.rm(root, { recursive: true, force: true }),
	};
}

const offlineTest = test.skipIf(process.platform === "win32");

offlineTest("release notices cover nested npm, alternate targets, and lock-only Rust crates", async () => {
	const f = await fixture();
	try {
		const nested = "node_modules/@scope/parent/node_modules/@scope/child";
		const cached = ".omp/tools";
		const sdk = "sdk/rust/omp-rpc";
		await Promise.all([
			f.npm("", { "@scope/parent": entry("@scope/parent"), "@scope/parent/@scope/child": entry("@scope/child") }),
			f.npm(cached, { "@scope/platform": entry("@scope/platform") }),
			f.manifest("node_modules/@scope/parent", "@scope/parent", "GPL-3.0-only OR (MIT AND Apache-2.0)"),
			f.manifest(nested, "@scope/child", "MIT"), f.write(`${nested}/NOTICE`, "Nested author attribution\n"),
			f.manifest("bun-cache/@scope/platform@1.0.0@@@1", "@scope/platform", "MIT"),
			f.write("bun-cache/@scope/platform@1.0.0@@@1/LICENSE.md", "Alternate-platform copyright\n"),
			f.write("Cargo.lock", lock(consistent)), f.write(`${sdk}/Cargo.lock`, lock(uluru)),
			f.write("cargo-cache/registry/src/index.crates.io-fixture/regular-1.0.0/Cargo.toml", '[package]\nname = "regular"\nversion = "1.0.0"\nlicense = "MIT/Apache-2.0"\n'),
			f.write("cargo-cache/registry/src/index.crates.io-fixture/regular-1.0.0/COPYING", "Rust copyright\n"),
			f.write(`${sdk}/metadata.json`, JSON.stringify({ packages: [{ ...uluru, license: "MPL-2.0", manifest_path: path.join(f.root, "uluru/Cargo.toml") }] })),
			f.write("uluru/LICENSE", "MPL notice text\n"),
		]);
		const result = await f.run("--notices");
		expect(result).toEqual({ code: 0, stderr: "" });
		const notices = await Bun.file(path.join(f.root, "THIRD-PARTY-NOTICES")).text();
		for (const text of ["Nested author attribution", "Alternate-platform copyright", "Rust copyright", "MPL notice text"]) {
			expect(notices).toContain(text);
		}
	} finally {
		await f.dispose();
	}
});

offlineTest("Cargo joins sparse registry, git revision, and separate workspace identities", async () => {
	const f = await fixture();
	try {
		const sdk = "sdk/rust/omp-rpc";
		const local = { name: "shared", version: "1.0.0" };
		const registry = { ...local, source: SOURCE };
		const git = { ...local, source: "git+https://example.invalid/code?branch=trunk#abc123" };
		await Promise.all([
			f.write("Cargo.lock", lock(registry, git, local)),
			f.write(`${sdk}/Cargo.lock`, lock(registry, local)),
			f.write("Cargo.toml", '[workspace]\nmembers = ["member"]\n[workspace.package]\nversion = "1.0.0"\nlicense = "MIT"\n'),
			f.write("member/Cargo.toml", '[package]\nname = "shared"\nversion.workspace = true\nlicense.workspace = true\n'),
			f.write("metadata.json", JSON.stringify({
				packages: [
					{
						...registry,
						source: "sparse+https://index.crates.io/",
						id: `${SOURCE}#shared@1.0.0`,
						license: "BSD-2-Clause",
						manifest_path: path.join(f.root, "registry/Cargo.toml"),
					},
					{
						...git,
						id: "git+https://example.invalid/code?branch=trunk#shared@1.0.0",
						license: "ISC",
						manifest_path: path.join(f.root, "git/Cargo.toml"),
					},
				],
			})),
			f.write(`${sdk}/metadata.json`, JSON.stringify({
				packages: [{
					...local,
					source: null,
					id: `path+file://${f.root}/${sdk}#shared@1.0.0`,
					license: "Apache-2.0",
					manifest_path: path.join(f.root, sdk, "Cargo.toml"),
				}],
			})),
		]);
		expect((await f.run("--report")).code).toBe(0);
		const { packages } = await f.report();
		expect(packages.map(({ source, license }: { source: string; license: string }) => [source, license])).toEqual([
			[git.source, "ISC"],
			[SOURCE, "BSD-2-Clause"],
			["workspace:member", "MIT"],
			[`workspace:${sdk}`, "Apache-2.0"],
		]);
	} finally {
		await f.dispose();
	}
});

offlineTest("an AND obligation, unapproved WITH exception, or malformed alternative blocks release", async () => {
	const f = await fixture();
	try {
		await Promise.all([
			f.npm("site", {
				mixed: entry("mixed"),
				exception: entry("exception"),
				malformed: entry("malformed"),
				gpl: entry("gpl"),
				lgpl: entry("lgpl"),
				sspl: entry("sspl"),
				unknown: entry("unknown"),
			}),
			f.manifest("site/node_modules/mixed", "mixed", "MIT AND (Apache-2.0 OR GPL-3.0-only) AND AGPL-3.0-only"),
			f.manifest("site/node_modules/exception", "exception", "Apache-2.0 WITH OpenSSL-exception"),
			f.manifest("site/node_modules/malformed", "malformed", "MIT OR ("),
			f.manifest("site/node_modules/gpl", "gpl", "GPL-3.0-only"),
			f.manifest("site/node_modules/lgpl", "lgpl", "LGPL-3.0-only"),
			f.manifest("site/node_modules/sspl", "sspl", "SSPL-1.0"),
			f.manifest("site/node_modules/unknown", "unknown", "unknown"),
		]);
		const result = await f.run("--notices");
		expect(result.code).toBe(1);
		for (const name of ["mixed", "exception", "malformed", "gpl", "lgpl", "sspl", "unknown"]) {
			expect(result.stderr).toContain(`${name}@1.0.0`);
		}
		expect(await Bun.file(path.join(f.root, "THIRD-PARTY-NOTICES")).exists()).toBe(false);
	} finally {
		await f.dispose();
	}
});

offlineTest("upstream notices and nearby versions cannot pass the strict gate", async () => {
	const f = await fixture();
	try {
		const example = "packages/coding-agent/examples/extensions/with-deps";
		await Promise.all([
			f.npm("", { proof: entry("proof"), unknown: entry("unknown") }),
			f.manifest("node_modules/unknown", "unknown", "MIT", "1.0.1"),
			f.write(`${example}/package-lock.json`, JSON.stringify({
				lockfileVersion: 3, packages: { "node_modules/embedded": { version: "1.0.0", license: "MIT" } },
			})),
			f.write(`${example}/node_modules/embedded/package.json`, '{"name":"embedded","version":"1.0.0"}'),
			f.write("packages/coding-agent/THIRD-PARTY-NOTICES.txt", "- proof 1.0.0 — MIT\n"),
			f.write("Cargo.lock", lock(consistent)),
			f.write("packages/natives/THIRD-PARTY-NOTICES.txt", "\nLicense: MIT License (MIT)\nUsed by:\n- regular 1.0.0\n\nFull license text:\n"),
		]);
		const checked = await f.run();
		expect(checked.code).toBe(1);
		for (const name of ["proof", "unknown", "regular"]) expect(checked.stderr).toContain(`${name}@1.0.0: Unknown`);
		expect((await f.run("--report")).code).toBe(1);
		const report = await Bun.file(path.join(f.root, "docs/trailcam/licenses.md")).text();
		expect(report).toMatch(/\| proof \| 1\.0\.0 \| Unknown \| flagged.*upstream notice: MIT/);
		expect(report).toMatch(/\| regular \| 1\.0\.0 \| Unknown \| flagged.*upstream notice: MIT/);
		expect(report).toMatch(/\| unknown \| 1\.0\.0 \| Unknown \| flagged/);
		const json = await f.report();
		expect(json.summary).toEqual({
			npm: { total: 3, flagged: 2, unknown: 2 },
			Rust: { total: 1, flagged: 1, unknown: 1 },
		});
		expect(json.packages).toContainEqual(expect.objectContaining({
			name: "proof", license: null, allowed: false, noticeLicense: "MIT",
		}));
		expect(json.packages).toContainEqual(expect.objectContaining({
			name: "embedded", license: "MIT", allowed: true,
		}));
	} finally {
		await f.dispose();
	}
});

offlineTest("a written decision approves only the named source, version and declaration", async () => {
	const f = await fixture();
	try {
		await Promise.all([
			f.npm("", { custom: entry("custom") }),
			f.manifest("node_modules/custom", "custom", "LicenseRef-Reviewed"),
			f.write("scripts/trailcam/license-decisions.toml", '[[decision]]\necosystem = "npm"\nname = "custom"\nversion = "1.0.0"\nsource = "npm registry"\nlicense = "LicenseRef-Reviewed"\nreason = "Reviewed terms for this version."\n'),
		]);
		expect((await f.run()).code).toBe(0);
		await f.manifest("node_modules/custom", "custom", "LicenseRef-Different");
		expect((await f.run()).code).toBe(1);
		await Promise.all([
			f.npm("", { custom: entry("custom", "1.1.0") }),
			f.manifest("node_modules/custom", "custom", "LicenseRef-Reviewed", "1.1.0"),
		]);
		expect((await f.run()).code).toBe(1);
	} finally {
		await f.dispose();
	}
});

offlineTest("failed Cargo metadata is not a clean scan even if manifests supply all licenses", async () => {
	const f = await fixture();
	try {
		await f.cargo(1);
		const result = await f.run("--report");
		expect(result.code).toBe(1);
		const json = await f.report();
		expect(json.errors).toEqual([
			"cargo metadata (.): registry cache unavailable",
			"cargo metadata (sdk/rust/omp-rpc): registry cache unavailable",
		]);
	} finally {
		await f.dispose();
	}
});
