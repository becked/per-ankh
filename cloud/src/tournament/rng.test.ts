import { describe, expect, it } from "vitest";
import { createRng } from "./rng";

// Round generation relies on one seed giving one sequence. The map redraw
// relies on a fresh seed giving another.
describe("createRng", () => {
	const draws = (seed: string) => {
		const rng = createRng(seed);
		return Array.from({ length: 20 }, () => rng());
	};

	it("returns the same numbers in [0, 1) for the same seed", () => {
		const a = draws("round-1");
		expect(draws("round-1")).toEqual(a);
		for (const d of a) {
			expect(d).toBeGreaterThanOrEqual(0);
			expect(d).toBeLessThan(1);
		}
	});

	it("returns different numbers for a different seed", () => {
		expect(draws("round-2")).not.toEqual(draws("round-1"));
	});
});
