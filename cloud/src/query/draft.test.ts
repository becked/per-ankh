// The client's draft (src/lib/query/selection.ts, describe.ts) against the
// catalog and the parser this package serves.

import { describe, expect, it } from "vitest";

import { describeDraft } from "../../../src/lib/query/describe";
import {
	canonicalQuery,
	draftFromParams,
} from "../../../src/lib/query/selection";
import { serializeCatalog } from "./catalog";
import { canonicalSelection, parseSelection } from "./select";

const catalog = serializeCatalog();
const draftOf = (qs: string) =>
	draftFromParams(catalog, new URLSearchParams(qs));

const SHARE =
	"source=player_summaries&dim=player&measure=seat_share&share=families:in:FAMILYCLASS_LANDOWNERS&share=map_size:in:B,A&f=is_human:in:1";
const OF_TOTAL =
	"source=law_events&dim=law&measure=adoptions&of_total=1&f=law:in:LAW_EXPLORATION,LAW_EPICS";

describe("canonicalQuery", () => {
	it.each([SHARE, OF_TOTAL])("writes what the Worker writes: %s", (qs) => {
		const parsed = parseSelection(new URLSearchParams(qs));
		if (!parsed.ok) throw new Error(parsed.message);
		expect(canonicalQuery(draftOf(qs), catalog)).toBe(
			canonicalSelection(parsed.selection),
		);
	});

	it("keeps conditions and of_total out of a URL whose measure takes neither", () => {
		const draft = {
			...draftOf(SHARE),
			ofTotal: true,
			measure: "avg_points",
		};
		expect(canonicalQuery(draft, catalog)).toBe(
			"source=player_summaries&dim=player&measure=avg_points&f=is_human:in:1",
		);
		// The conditions come back with the measure.
		expect(
			canonicalQuery({ ...draft, measure: "seat_share" }, catalog),
		).toContain("&share=families:in:FAMILYCLASS_LANDOWNERS");
	});

	it("drops of_total with the last grouping", () => {
		const draft = { ...draftOf(OF_TOTAL), dimensions: [] };
		expect(canonicalQuery(draft, catalog)).not.toContain("of_total");
	});
});

describe("describeDraft", () => {
	it("keeps the conditions apart from the filters", () => {
		expect(
			describeDraft(
				draftOf(
					"source=player_summaries&dim=player&measure=seat_share&share=families:in:FAMILYCLASS_LANDOWNERS&f=is_human:in:1",
				),
				catalog,
			),
		).toBe(
			"Share of matches played (%) in which families is Landowners, by player, where human is Yes",
		);
	});

	it("says that each row shows its share of the total", () => {
		expect(describeDraft(draftOf(OF_TOTAL), catalog)).toBe(
			"Adoptions by law, with each row's share of the total, where law is Exploration or Epics",
		);
	});
});
