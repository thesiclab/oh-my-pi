import { expect, test } from "bun:test";
import { WrappedCopyLine } from "../../src/text/copy-rows";

test("reconstructs repeated words, elided tab stops and in-word wraps without inserting separators", () => {
	const line = new WrappedCopyLine("echo echo  \t  payloadpayload\\  ", 0, 3);
	const rows = ["echo echo", "payload", "payload\\"].map((fragment, i) => line.take(fragment, i === 2));
	expect(rows.map(row => (row.join ?? "") + row.text).join("")).toBe("echo echo  \t  payloadpayload\\  ");
	expect(rows[1]?.join).toBe("  \t  ");
	expect(rows[2]?.join).toBe("");
});

test("distinguishes a painter inset from source indentation when the first row holds no glyph", () => {
	const line = new WrappedCopyLine("  \t  command", 2, 3);
	const head = line.take("", false);
	const tail = line.take("command", true);
	expect(head.text + tail.join + tail.text).toBe("\t  command");
	const short = new WrappedCopyLine("  \t  x", 2, 3).take("       x", true);
	expect(short.col).toBe(2);
	expect(short.text).toBe("\t  x");
});
