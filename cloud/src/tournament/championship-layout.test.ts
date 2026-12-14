// Tests for the championship bracket's cell layout, which lives in the
// SvelteKit tree at src/lib/tournament/championship-layout.ts. The frontend
// has no test runner and the module is dependency-free, so the test is here,
// the same reach projected-totals.test.ts makes.

import { describe, expect, it } from "vitest";
import { championshipCells } from "../../../src/lib/tournament/championship-layout";

interface TestMatch {
	match_id: string;
	match_index: number;
	winner_slot_id: string | null;
}

const match = (
	id: string,
	index: number,
	winner: string | null = null,
): TestMatch => ({ match_id: id, match_index: index, winner_slot_id: winner });

// An 8-bracket's round 1, with the given winners by match_index.
const quarterfinals = (winners: Record<number, string>) => ({
	round_id: "r1",
	round_number: 1,
	matches: [1, 2, 3, 4].map((i) => match(`qf${i}`, i, winners[i] ?? null)),
});

// Each round as a list of cells: a real match's id, or the two seats of an
// empty cell.
const cellsOf = (rounds: ReturnType<typeof championshipCells<TestMatch>>) =>
	rounds.map((r) =>
		r.cells.map((c) =>
			c.match ? c.match.match_id : [c.slot_a_id, c.slot_b_id],
		),
	);

describe("championshipCells", () => {
	it("returns nothing before round 1 exists", () => {
		expect(championshipCells<TestMatch>([])).toEqual([]);
	});

	it("lays out every round at its full size from round 1 alone", () => {
		const layout = championshipCells([quarterfinals({})]);
		expect(layout.map((r) => r.round_id)).toEqual(["r1", null, null]);
		expect(layout.map((r) => r.round_number)).toEqual([1, 2, 3]);
		expect(cellsOf(layout)).toEqual([
			["qf1", "qf2", "qf3", "qf4"],
			[
				[null, null],
				[null, null],
			],
			[[null, null]],
		]);
	});

	it("keeps an empty cell beside a real match in a partly created round", () => {
		const layout = championshipCells([
			quarterfinals({ 1: "a", 2: "b", 3: "c" }),
			{ round_id: "r2", round_number: 2, matches: [match("sf1", 1)] },
		]);
		// Semifinal 2 waits on quarterfinal 4, and shows quarterfinal 3's
		// winner in the seat it has earned.
		expect(cellsOf(layout)[1]).toEqual(["sf1", ["c", null]]);
		expect(cellsOf(layout)[2]).toEqual([[null, null]]);
	});

	it("fills a round row that holds no matches with empty cells", () => {
		// A reverted quarterfinal deleted the semifinal it fed. The round row
		// stays.
		const layout = championshipCells([
			quarterfinals({ 2: "b", 3: "c" }),
			{ round_id: "r2", round_number: 2, matches: [] },
		]);
		expect(layout[1].round_id).toBe("r2");
		expect(cellsOf(layout)[1]).toEqual([
			[null, "b"],
			["c", null],
		]);
	});

	it("places a match by its match_index, not its place in the list", () => {
		// Semifinal 2 was created first, so it is the round's only match.
		const layout = championshipCells([
			quarterfinals({ 1: "a", 3: "c", 4: "d" }),
			{ round_id: "r2", round_number: 2, matches: [match("sf2", 2)] },
		]);
		expect(cellsOf(layout)[1]).toEqual([["a", null], "sf2"]);
	});

	it("seats a decided semifinal's winner in the Final's empty cell", () => {
		const layout = championshipCells([
			quarterfinals({ 1: "a", 2: "b", 3: "c", 4: "d" }),
			{
				round_id: "r2",
				round_number: 2,
				matches: [match("sf2", 2), match("sf1", 1, "a")],
			},
		]);
		expect(cellsOf(layout)[1]).toEqual(["sf1", "sf2"]);
		expect(cellsOf(layout)[2]).toEqual([["a", null]]);
	});
});
