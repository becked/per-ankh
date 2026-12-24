import { describe, expect, it } from "vitest";
import { textWidth, wrapText, type TextStyle } from "./wrap";

const STYLE: TextStyle = { size: 20, weight: 400 };

describe("textWidth", () => {
	it("scales with the size and is wider in the bold face", () => {
		const width = textWidth("Per Ankh", STYLE);
		expect(width).toBeGreaterThan(0);
		expect(textWidth("Per Ankh", { ...STYLE, size: 40 })).toBeCloseTo(
			2 * width,
		);
		expect(textWidth("Per Ankh", { ...STYLE, weight: 700 })).toBeGreaterThan(
			width,
		);
	});

	it("counts a character outside the baked faces, which draws as a gap", () => {
		expect(textWidth("aЖ", STYLE)).toBeGreaterThan(textWidth("a", STYLE));
	});
});

describe("wrapText", () => {
	const words = "one two three four five six seven eight nine ten";

	it("breaks at spaces and keeps every word when the lines are enough", () => {
		const lines = wrapText(words, STYLE, 120, 10);
		expect(lines.length).toBeGreaterThan(1);
		expect(lines.join(" ")).toBe(words);
		for (const line of lines) {
			expect(textWidth(line, STYLE)).toBeLessThanOrEqual(120);
		}
	});

	it("ends the last line with an ellipsis that fits when there is more", () => {
		const lines = wrapText(words, STYLE, 120, 2);
		expect(lines).toHaveLength(2);
		expect(lines[1]).toMatch(/\w…$/);
		expect(textWidth(lines[1], STYLE)).toBeLessThanOrEqual(120);
	});

	it("splits a word wider than a line", () => {
		const word = "w".repeat(40);
		const lines = wrapText(word, STYLE, 120, 10);
		expect(lines.length).toBeGreaterThan(1);
		expect(lines.join("")).toBe(word);
	});

	it("gives no lines for empty text", () => {
		expect(wrapText(" ", STYLE, 120, 3)).toEqual([]);
	});
});
