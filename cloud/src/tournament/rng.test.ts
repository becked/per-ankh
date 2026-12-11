import { describe, expect, it } from "vitest";
import { createSecureRng } from "./rng";

describe("createSecureRng", () => {
	it("returns numbers in [0, 1) that differ between calls", () => {
		const rng = createSecureRng();
		const draws = Array.from({ length: 50 }, () => rng());
		for (const d of draws) {
			expect(d).toBeGreaterThanOrEqual(0);
			expect(d).toBeLessThan(1);
		}
		expect(new Set(draws).size).toBeGreaterThan(1);
	});
});
