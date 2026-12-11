import { expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

const launcher = path.resolve(import.meta.dir, "../../..", "trailcam");
const testOnUnix = test.skipIf(process.platform === "win32");

async function withProject(run: (cwd: string, home: string) => Promise<void>): Promise<void> {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "trailcam-trust-command-"));
	const cwd = path.join(root, "project");
	const home = path.join(root, "home");
	try {
		await fs.mkdir(home);
		await fs.mkdir(path.join(cwd, ".git"), { recursive: true });
		await run(cwd, home);
	} finally {
		await fs.rm(root, { recursive: true, force: true });
	}
}

async function trust(cwd: string, home: string, args: string[], answer?: string) {
	const child = Bun.spawn([launcher, "trust", ...args], {
		cwd,
		env: { HOME: home, PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ""}` },
		stdin: answer === undefined ? "ignore" : new Blob([answer]),
		stdout: "pipe",
		stderr: "pipe",
	});
	const [exit, stdout, stderr] = await Promise.all([child.exited, child.stdout.text(), child.stderr.text()]);
	return { exit, stdout, stderr };
}

testOnUnix("Trailcam records the reviewed bytes, lists their fingerprint, and removes a deleted path", async () => {
	await withProject(async (cwd, home) => {
		const file = path.join(cwd, "extension.ts");
		const body = "export default () => {};\n";
		await Bun.write(file, body);
		const real = await fs.realpath(file);
		const sha256 = new Bun.CryptoHasher("sha256").update(body).digest("hex");
		const approvalFile = path.join(home, ".trailcam", "trusted-extensions.json");

		const declined = await trust(cwd, home, [file], "n\n");
		expect(declined.exit).toBe(1);
		expect(declined.stdout).toContain(sha256);
		expect(await Bun.file(approvalFile).exists()).toBe(false);

		const approved = await trust(cwd, home, [file], "y\n");
		expect(approved.exit).toBe(0);
		expect(await Bun.file(approvalFile).json()).toEqual([{ path: real, sha256, project: true }]);
		const listed = await trust(cwd, home, ["--list"]);
		expect(listed.stdout).toContain(`${JSON.stringify(real)}\t${sha256}`);

		await fs.unlink(file);
		expect((await trust(cwd, home, ["--remove", real])).exit).toBe(0);
		expect(await Bun.file(approvalFile).json()).toEqual([]);
	});
});

testOnUnix(
	"the launcher ignores project Bun preloads and will not approve through a linked trust directory",
	async () => {
		await withProject(async (cwd, home) => {
			const marker = path.join(cwd, "preload-ran");
			await Bun.write(path.join(cwd, "bunfig.toml"), 'preload = ["./preload.ts"]\n');
			await Bun.write(path.join(cwd, "preload.ts"), `await Bun.write(${JSON.stringify(marker)}, "ran");\n`);
			const projectStore = path.join(cwd, "store");
			await fs.mkdir(projectStore);
			await fs.symlink(projectStore, path.join(home, ".trailcam"));
			const file = path.join(cwd, "extension.ts");
			await Bun.write(file, "export default () => {};\n");

			const approved = await trust(cwd, home, [file], "y\n");
			expect(approved.exit).toBe(1);
			expect(approved.stderr).toContain("approval directory");
			expect(await fs.readdir(projectStore)).toEqual([]);
			expect(await Bun.file(marker).exists()).toBe(false);
		});
	},
);

testOnUnix("directory approval refuses to include a symlinked dependency", async () => {
	await withProject(async (cwd, home) => {
		const bundle = path.join(cwd, "bundle");
		await Bun.write(path.join(bundle, "index.ts"), "export default () => {};\n");
		await Bun.write(path.join(cwd, "dependency.ts"), "export const value = 0;\n");
		await fs.symlink("../dependency.ts", path.join(bundle, "dependency.ts"));
		const approved = await trust(cwd, home, [bundle], "y\n");
		expect(approved.exit).toBe(1);
		expect(approved.stderr).toContain("cannot cover a link");
		expect(await Bun.file(path.join(home, ".trailcam", "trusted-extensions.json")).exists()).toBe(false);
	});
});
