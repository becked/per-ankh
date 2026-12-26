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

const ids = (open: ReturnType<typeof openPredictions>) =>
	open.map((m) => m.match_id);

describe("openPredictions", () => {
	it("lists pickable matches with no pick or a void one", () => {
		expect(
			ids(
				openPredictions(
					[
						prediction("none"),
						prediction("void", true, "void"),
						prediction("picked", true, "open"),
						prediction("locked", false),
					],
					[match("none"), match("void"), match("picked"), match("locked")],
				),
			),
		).toEqual(["none", "void"]);
	});

	it("orders by earliest part, unscheduled last", () => {
		expect(
			ids(
				openPredictions(
					[prediction("unscheduled"), prediction("late"), prediction("soon")],
					[
						match("unscheduled", null),
						match("late", null, "2026-06-04T00:00:00Z"),
						match("soon", "2026-06-05T00:00:00Z", "2026-06-03T00:00:00Z"),
					],
				),
			),
		).toEqual(["soon", "late", "unscheduled"]);
	});
});
