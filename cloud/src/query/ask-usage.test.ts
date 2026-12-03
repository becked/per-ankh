import { describe, expect, it } from "vitest";
import { RESERVED_QUESTION_USAGE, settledUsage } from "./ask-usage";

describe("settledUsage", () => {
	it("sums a question's calls", () => {
		expect(
			settledUsage([
				{ inputTokens: 9000, cachedInputTokens: 8800, outputTokens: 120 },
				{ inputTokens: 9300, cachedInputTokens: 9000, outputTokens: 90 },
			]),
		).toEqual({
			inputTokens: 18300,
			cachedInputTokens: 17800,
			outputTokens: 210,
		});
	});

	it("counts a call that reported no input tokens at the reservation", () => {
		const settled = settledUsage([
			{ inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
		]);
		expect(settled.inputTokens * 2).toBe(RESERVED_QUESTION_USAGE.inputTokens);
		expect(settled.outputTokens * 2).toBe(RESERVED_QUESTION_USAGE.outputTokens);
		expect(settled.cachedInputTokens).toBe(0);
	});

	it("clamps cached tokens to input tokens", () => {
		expect(
			settledUsage([
				{ inputTokens: 100, cachedInputTokens: 500, outputTokens: 10 },
			]).cachedInputTokens,
		).toBe(100);
	});
});
