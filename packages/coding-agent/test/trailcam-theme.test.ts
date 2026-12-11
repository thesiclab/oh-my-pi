import { expect, test } from "bun:test";
import { BACKGROUND_KEYS, FOREGROUND_KEYS, validateThemeJson } from "../../tui/src/theme/schema";
import { relativeLuminance } from "../../utils/src/color";
import { withTrailcamExtension } from "../src/trailcam/preload";
import { trailcamThemes } from "../src/trailcam/themes";

for (const theme of Object.values(trailcamThemes)) {
	test(`${theme.name} has at least 4.5:1 contrast on its declared surfaces`, () => {
		const { colors, terminal, vars } = validateThemeJson(theme.name, theme);
		const luminance = (value: string | number | undefined): number => {
			const hex = typeof value === "string" ? (vars?.[value] ?? value) : value;
			const result = hex === undefined ? undefined : relativeLuminance(hex);
			if (result === undefined) throw new Error(`Missing explicit color: ${value}`);
			return result;
		};
		const backgrounds = [
			["terminal.background", luminance(terminal?.background)],
			["terminal.chrome", luminance(terminal?.chrome)],
			["terminal.widget", luminance(terminal?.widget)],
			...BACKGROUND_KEYS.map(key => [key, luminance(colors[key])] as const),
		] as const;
		for (const key of FOREGROUND_KEYS) {
			if (colors[key] === undefined) continue;
			const fg = luminance(colors[key]);
			for (const [surface, bg] of backgrounds) {
				const ratio = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
				expect(ratio, `${key} on ${surface}`).toBeGreaterThanOrEqual(4.5);
			}
		}
	});
}

test("README identifies Trailcam CLI and credits both upstreams and their MIT license", async () => {
	const readme = await Bun.file(new URL("../../../README.md", import.meta.url)).text();
	expect(readme).toMatch(/^# Trailcam CLI\n/);
	expect(readme).toContain("independent fork of [Oh My Pi](https://github.com/can1357/oh-my-pi)");
	expect(readme).toContain("[Pi](https://github.com/badlogic/pi-mono)");
	expect(readme).toContain("[MIT license](LICENSE)");
	expect(readme).toContain("[NOTICE.md](NOTICE.md)");
});

test("the default launch uses the bundled extension and leaves literal flags in the prompt", async () => {
	const argv = ["--profile", "field", "--system-prompt", "--no-tools", "--", "--no-extensions"];
	const [extension, ...forwarded] = withTrailcamExtension(argv);
	expect(forwarded).toEqual(argv);
	const path = extension.replace(/^--extension=/, "");
	expect(path).not.toBe(extension);
	expect(await Bun.file(path).exists()).toBe(true);
	expect(withTrailcamExtension([extension, ...argv])).toEqual([extension, ...argv]);
});

test.each([
	{ label: "extension discovery opt-out", argv: ["launch", "--no-extensions"] },
	{ label: "no-tools launch", argv: ["--no-tools"] },
	{ label: "trusted-extension allowlist", argv: ["--profile=field", "--trusted-extension=/tmp/allowed.ts"] },
	{ label: "management command behind a leading flag", argv: ["--cwd", ".", "plugin", "list"] },
	{ label: "native shell", argv: ["bash", "-c", "printf hello"] },
	{ label: "worker re-entry", argv: ["__omp_worker_tab"] },
])("leaves $label untouched", ({ argv }: { argv: readonly string[] }) => {
	expect(withTrailcamExtension([...argv])).toEqual([...argv]);
});
