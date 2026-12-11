import { describe, expect, it } from "bun:test";
import { isFur, motionSmear, SASSY_STRIDE, SASSY_STRIDE_SMALL, type Sprite } from "../../../src/ui/welcome/sassy";

const SPRITES: readonly Sprite[] = [SASSY_STRIDE, SASSY_STRIDE_SMALL];

describe("Sassy sprites", () => {
	it("are rectangular, fill whole terminal rows and keep their eyes on fur", () => {
		for (const s of SPRITES) {
			expect(s.height % 2).toBe(0);
			expect(s.rows.every(row => row.length === s.width && /^[#.]+$/.test(row))).toBe(true);
			expect(s.eyes.length).toBe(2);
			for (const [x, y] of s.eyes) expect(isFur(s, x, y)).toBe(true);
		}
	});
});

describe("motionSmear", () => {
	it("trails each run's left edge but never closes a gap", () => {
		// Two runs with a 2 px gap between them.
		const s: Sprite = {
			width: 8,
			height: 2,
			rows: ["..##..##", "........"],
			eyes: [],
			facing: "right",
		};
		const smear = motionSmear(s, 2);
		const row = Array.from(smear.data.subarray(0, smear.width));
		// Layer x = sprite x + 2. The second run smears one pixel into the gap and leaves one open.
		expect(row).toEqual([0, 0, 2, 1, 0, 0, 0, 1, 0, 0]);
	});
});
