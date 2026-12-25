import { describe, expect, it } from "vitest";
import { openPredictions } from "../../../src/lib/tournament/open-predictions";

const prediction = (
	match_id: string,
	can_pick = true,
	outcome: string | null = null,
) => ({ match_id, can_pick, my_pick: outcome === null ? null : { outcome } });
const match = (match_id: string, ...times: (string | null)[]) => ({
	match_id,
	parts: times.map((scheduled_at) => ({ scheduled_at })),
});

describe("openPredictions", () => {
	it("counts pickable matches with no pick or a void one", () => {
		expect(
			openPredictions(
				[
					prediction("none"),
					prediction("void", true, "void"),
					prediction("picked", true, "open"),
					prediction("locked", false),
				],
				[],
			),
		).toEqual({ count: 2, firstLockAt: null });
	});

	it("gives the earliest part among the open matches only", () => {
		expect(
			openPredictions(
				[prediction("a"), prediction("b"), prediction("picked", true, "open")],
				[
					match("a", "2026-06-05T00:00:00Z", "2026-06-03T00:00:00Z"),
					match("b", null, "2026-06-04T00:00:00Z"),
					match("picked", "2026-06-01T00:00:00Z"),
				],
			),
		).toEqual({ count: 2, firstLockAt: "2026-06-03T00:00:00Z" });
	});
});
