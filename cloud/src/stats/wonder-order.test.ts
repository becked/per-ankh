import { describe, expect, it } from "vitest";
import { tallyBuildOrder, wilsonInterval } from "./wonder-order";

describe("tallyBuildOrder", () => {
	it("puts the earlier build first, and any build before none", () => {
		const t = tallyBuildOrder([
			{
				open: ["A", "B", "C"],
				builtTurn: new Map([
					["A", 40],
					["B", 30],
				]),
			},
		]);
		expect(t.get("B")).toEqual({ games: 1, compared: 2, first: 2 });
		expect(t.get("A")).toEqual({ games: 1, compared: 2, first: 1 });
		expect(t.get("C")).toEqual({ games: 1, compared: 2, first: 0 });
	});

	it("leaves out a pair nobody built and a pair finished on one turn", () => {
		const t = tallyBuildOrder([
			{ open: ["A", "B"], builtTurn: new Map() },
			{
				open: ["A", "B"],
				builtTurn: new Map([
					["A", 30],
					["B", 30],
				]),
			},
		]);
		expect(t.size).toBe(0);
	});
});

describe("wilsonInterval", () => {
	it("matches the published interval for 8 of 10", () => {
		const { low, high } = wilsonInterval(0.8, 10);
		expect(low).toBeCloseTo(0.4902, 3);
		expect(high).toBeCloseTo(0.9433, 3);
	});

	it("keeps a width at 0% and has no range without a sample", () => {
		const { low, high } = wilsonInterval(0, 20);
		expect(low).toBe(0);
		expect(high).toBeGreaterThan(0.1);
		expect(wilsonInterval(null, 0)).toEqual({ low: null, high: null });
	});
});
