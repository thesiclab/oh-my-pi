import { describe, expect, it } from "bun:test";
import { useModeHarness } from "./helpers/tcodingagen19";

// Custom editor components (`setEditorComponent`) are gone: extensions hook the composer
// (`addKeyHandler`/`addDecorator`/`setSubmitTransform`/`setShape`). What stays is the startup gate.
describe("InteractiveMode composer startup submit gate", () => {
	const h = useModeHarness();

	it("keeps later typing separate from an early submission", () => {
		const sent: string[] = [];
		h.mode.composer.onSubmit = text => { sent.push(text); };
		h.mode.composer.setText("first");
		h.mode.composer.submit();
		h.mode.composer.setText("second");
		expect(sent).toEqual([]);
		h.mode.composer.releaseStartupSubmissions();
		expect(sent).toEqual(["first"]);
		expect(h.mode.composer.text()).toBe("second");
	});
});
