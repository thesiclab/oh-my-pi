import { expect, test } from "bun:test";
import { createRoot, jsx, resolveChildren } from "@oh-my-pi/pi-tui";
import { staticEnvironment } from "@oh-my-pi/pi-tui/term/paint";
import { renderBlock } from "@oh-my-pi/pi-tui/term/render";
import { stripEscapes } from "@oh-my-pi/pi-tui/text/ansi";
import { keyStyleOf } from "@oh-my-pi/pi-tui/theme/keys";
import { createTheme } from "@oh-my-pi/pi-tui/theme/theme";
import { trailcamThemes } from "../../../src/trailcam/themes";
import { SplashView } from "../../../src/ui/setup/splash";
import { welcomeTip } from "../../../src/ui/welcome/tips";
import { Welcome, WelcomeModel, WorkshopWelcome } from "../../../src/ui/welcome/welcome";

test.each([
	[80, "dark", undefined, "[Si][C]  Trailcam  The SiC Lab · Dan & Mabus"],
	[52, "light", undefined, "[Si][C]  Trailcam  The SiC Lab · Dan & Mabus"],
	[80, "dark", "Bootprint", "Bootprint  Trailcam  The SiC Lab · Dan & Mabus"],
] as const)("Workshop masthead at %i columns in %s (mark: %s)", (width, variant, mark, title) => {
	const theme = createTheme(trailcamThemes[variant]);
	createRoot(dispose => {
		try {
			const node = resolveChildren(jsx(WorkshopWelcome, { mark }))()[0]!;
			const { rows } = renderBlock(node, width, { theme, height: 24 });
			expect(rows.map(row => stripEscapes(row).trim())).toEqual([
				"",
				title,
				"Describe a task, or type / for commands.",
			]);
		} finally {
			dispose();
		}
	});
});

test.each(["dark", "light"] as const)("the %s welcome fits the lockup and update progress at 80 columns", variant => {
	const theme = createTheme(trailcamThemes[variant], { symbolPreset: "ascii" });
	const env = staticEnvironment(theme, { now: 0 });
	createRoot(dispose => {
		try {
			const model = new WelcomeModel("1.2.3");
			const node = resolveChildren(
				jsx(Welcome, {
					version: model.version,
					update: model.update,
					tip: () => welcomeTip(0),
					keys: () => keyStyleOf(theme.symbols, "linux"),
					introStart: model.introStart,
				}),
			)()[0]!;
			const paint = (width = 80) => renderBlock(node, width, { env }).rows;
			expect(paint()[0]).toContain(theme.style("accent strong", "[Si][C]"));
			expect(paint().map(row => stripEscapes(row).trim()).join("\n")).toMatchInlineSnapshot(`
				"[Si][C]  Trailcam
				The SiC Lab · Dan & Mabus
				v1.2.3

				Tip: Describe what you want changed and how to check the result."
			`);
			model.update.set({ phase: "updating", version: "1.2.4", fraction: 0.4 });
			expect(paint().map(stripEscapes)[2]?.trim()).toBe("v1.2.3 → v1.2.4 ====------ 40%");
			expect(paint(24).map(stripEscapes)[2]?.trim()).toBe("v1.2.3 → v1.2.4 40%");
			model.update.set({ phase: "ready", version: "1.2.4" });
			expect(paint().map(stripEscapes)[2]).toContain("next launch");
			model.update.set({ phase: "failed", version: "1.2.4" });
			expect(paint().map(stripEscapes)[2]).toContain("update failed");
		} finally {
			dispose();
		}
	});
});

test("a welcome tip uses the current keybinding and glyph style", () => {
	const theme = createTheme(trailcamThemes.light, { symbolPreset: "ascii" });
	createRoot(dispose => {
		try {
			const model = new WelcomeModel("1.2.3");
			const node = resolveChildren(
				jsx(Welcome, {
					version: model.version,
					update: model.update,
					tip: () => "Press {action:app.history.search} to search, then {key:enter} to select.",
					keys: () => ({ ...keyStyleOf(theme.symbols, "linux"), action: () => "Ctrl+H" }),
					introStart: model.introStart,
				}),
			)()[0]!;
			expect(renderBlock(node, 80, { theme }).rows.map(row => stripEscapes(row).trim())).toContain(
				"Tip: Press Ctrl+H to search, then Enter to select.",
			);
		} finally {
			dispose();
		}
	});
});

test("the terminal splash uses the compact lockup at 52 columns with ASCII key hints", () => {
	const theme = createTheme(trailcamThemes.dark, { symbolPreset: "ascii" });
	const env = staticEnvironment(theme, { now: 0, reduceMotion: true });
	createRoot(dispose => {
		try {
			const splash = resolveChildren(jsx(SplashView, { version: "1.2.3", start: 0 }))()[0]!;
			const { rows, hits } = renderBlock(splash, 52, { env, height: 24 });
			expect(rows).toHaveLength(24);
			expect(rows.map(row => stripEscapes(row).trim()).filter(Boolean)).toEqual([
				"[Si][C]  Trailcam",
				"The SiC Lab · Dan & Mabus",
				"v1.2.3",
				"Press Enter to begin",
			]);
			expect(hits?.[0]).toMatchObject({ act: "skip", width: 52, height: 24 });
		} finally {
			dispose();
		}
	});
});
