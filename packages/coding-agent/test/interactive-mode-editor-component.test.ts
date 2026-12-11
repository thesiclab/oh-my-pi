import { describe, expect, it } from "bun:test";
import { useModeHarness } from "./helpers/tcodingagen19";

// Custom editor components (`setEditorComponent`) are gone: extensions hook the composer
// (`addKeyHandler`/`addDecorator`/`setSubmitTransform`/`setShape`). What stays is the startup gate.
describe("InteractiveMode composer startup submit gate", () => {
	const h = useModeHarness();

	it("keeps later typing separate from an early submission", async () => {
		const sent: string[] = [];
		h.mode.composer.onSubmit = text => {
			sent.push(text);
		};
		h.mode.composer.setText("first");
		h.mode.composer.submit();
		h.mode.composer.setText("second");
		expect(sent).toEqual([]);
		await h.mode.composer.releaseStartupSubmissions(async () => true);
		expect(sent).toEqual(["first"]);
		expect(h.mode.composer.text()).toBe("second");
	});

	it.each(["veto", "destination changed"])("restores every unsent draft in order on %s", async reason => {
		const composer = h.mode.composer;
		const sent: string[] = [];
		composer.onSubmit = text => {
			sent.push(text);
		};
		for (const text of ["first", "second"]) {
			composer.setText(text);
			composer.submit();
		}
		composer.setText("tail");
		if (reason === "veto") composer.setSubmitTransform(() => undefined);
		await composer.releaseStartupSubmissions(async () => reason === "veto");
		expect(sent).toEqual([]);
		expect(composer.text()).toBe("first\n\nsecond\n\ntail");
	});

	it("replays an attachment Enter after the earlier draft, without another keypress", async () => {
		const composer = h.mode.composer;
		const sent: string[] = [];
		composer.onSubmit = text => {
			sent.push(text);
		};
		composer.setText("first");
		composer.submit();
		composer.setText("second");
		const load = composer.beginAttachment("image");
		composer.submit();
		const drain = composer.releaseStartupSubmissions(async () => true);
		expect(sent).toEqual([]);
		load.land({ type: "image", data: "YQ==", mimeType: "image/png" }, undefined, undefined);
		await drain;
		expect(sent[0]).toBe("first");
		expect(sent[1]).toContain("second");
		expect(sent).toHaveLength(2);
	});
});
