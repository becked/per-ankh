import { describe, expect, it } from "vitest";

import { EXAMPLE_QUESTIONS } from "../../../src/lib/query/examples";
import { VOCABULARY_ROSTERS } from "../../../src/lib/query/vocabulary-rosters";
import { filterByKey } from "./catalog";
import { canonicalSelection, parseSelection } from "./select";

describe("the example questions", () => {
	it.each(EXAMPLE_QUESTIONS)("$question", ({ selection }) => {
		const parsed = parseSelection(new URLSearchParams(selection));
		if (!parsed.ok) throw new Error(parsed.message);
		expect(canonicalSelection(parsed.selection)).toBe(selection);

		// parseSelection takes any token as an enum value.
		for (const f of parsed.selection.filters) {
			const spec = filterByKey(parsed.source, f.key);
			if (spec?.type !== "enum" || !spec.vocabulary) continue;
			expect(VOCABULARY_ROSTERS[spec.vocabulary].options).toEqual(
				expect.arrayContaining(f.values),
			);
		}
	});
});
