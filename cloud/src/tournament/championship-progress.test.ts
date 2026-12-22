// Tests for the championship ranking, which lives in the SvelteKit tree at
// src/lib/tournament/championship-progress.ts. The test is here for the reason
// championship-layout.test.ts gives.

import { describe, expect, it } from "vitest";
import { rankChampionship } from "../../../src/lib/tournament/championship-progress";

const match = (a: string, b: string | null, winner: string | null = null) => ({
	status:
		b === null
			? ("bye" as const)
			: winner === null
				? ("pending" as const)
				: ("complete" as const),
	slot_a_id: a,
	slot_b_id: b,
	winner_slot_id: winner,
});

const slots = (n: number) =>
	Array.from({ length: n }, (_, i) => ({
		slot_id: `s${i + 1}`,
		championship_seed: i + 1,
	}));

const ranking = (
	n: number,
	...rounds: ReturnType<typeof match>[][]
): string[] =>
	rankChampionship({
		slots: slots(n).reverse(),
		rounds: rounds.map((matches, i) => ({ round_number: i + 1, matches })),
	}).map((r) => `${r.rank} ${r.slot_id} ${r.wins}-${r.losses}`);

describe("rankChampionship", () => {
	it("goes by seed before any result", () => {
		expect(ranking(4, [match("s1", "s4"), match("s2", "s3")])).toEqual([
			"1 s1 0-0",
			"2 s2 0-0",
			"3 s3 0-0",
			"4 s4 0-0",
		]);
	});

	it("puts a winner ahead of better seeds yet to play, and losers last", () => {
		expect(ranking(4, [match("s1", "s4"), match("s2", "s3", "s3")])).toEqual([
			"1 s3 1-0",
			"2 s1 0-0",
			"3 s4 0-0",
			"4 s2 0-1",
		]);
	});

	it("advances a bye without counting it as a win", () => {
		expect(ranking(3, [match("s1", null, "s1"), match("s2", "s3")])).toEqual([
			"1 s1 0-0",
			"2 s2 0-0",
			"3 s3 0-0",
		]);
	});

	it("ends with the champion, the runner-up, then the semifinal losers", () => {
		expect(
			ranking(
				4,
				[match("s1", "s4", "s4"), match("s2", "s3", "s2")],
				[match("s2", "s4", "s4")],
			),
		).toEqual(["1 s4 2-0", "2 s2 1-1", "3 s1 0-1", "4 s3 0-1"]);
	});
});
