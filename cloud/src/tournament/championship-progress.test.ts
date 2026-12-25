// Tests for the championship progress, which lives in the SvelteKit tree at
// src/lib/tournament/championship-progress.ts. The test is here for the reason
// championship-layout.test.ts gives.

import { describe, expect, it } from "vitest";
import {
	championshipProgress,
	championshipStandings,
	stillInByRound,
} from "../../../src/lib/tournament/championship-progress";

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

const progress = (...rounds: ReturnType<typeof match>[][]) =>
	Object.fromEntries(
		championshipProgress(
			rounds.map((matches, i) => ({ round_number: i + 1, matches })),
		),
	);

describe("championshipProgress", () => {
	it("reports a match without a result as pending", () => {
		expect(progress([match("s1", "s4")])).toEqual({
			s1: { lastRound: 1, outcome: "pending", wins: 0, losses: 0 },
			s4: { lastRound: 1, outcome: "pending", wins: 0, losses: 0 },
		});
	});

	it("advances a bye without counting it as a win", () => {
		expect(progress([match("s1", null, "s1")])).toEqual({
			s1: { lastRound: 1, outcome: "won", wins: 0, losses: 0 },
		});
	});

	it("keeps each slot's latest round and its record across rounds", () => {
		expect(
			progress(
				[match("s1", "s4", "s4"), match("s2", "s3", "s2")],
				[match("s2", "s4", "s4")],
			),
		).toEqual({
			s1: { lastRound: 1, outcome: "lost", wins: 0, losses: 1 },
			s2: { lastRound: 2, outcome: "lost", wins: 1, losses: 1 },
			s3: { lastRound: 1, outcome: "lost", wins: 0, losses: 1 },
			s4: { lastRound: 2, outcome: "won", wins: 2, losses: 0 },
		});
	});
});

describe("championshipStandings", () => {
	const slots = [4, 2, 3, 1].map((seed) => ({
		slot_id: `s${seed}`,
		championship_seed: seed,
	}));
	const semis = {
		round_number: 1,
		matches: [match("s1", "s4", "s4"), match("s2", "s3")],
	};
	const rows = (
		standings: ReturnType<typeof championshipStandings<(typeof slots)[number]>>,
	) =>
		standings.map((s) => [
			s.slot.slot_id,
			s.round,
			s.eliminated ? "out" : s.isChampion ? "champion" : "in",
		]);

	it("lists every slot in seed order with the round it is in", () => {
		expect(rows(championshipStandings(slots, [semis], false))).toEqual([
			["s1", 1, "out"],
			["s2", 1, "in"],
			["s3", 1, "in"],
			["s4", 2, "in"],
		]);
	});

	it("groups the players still in by round, furthest first", () => {
		const groups = stillInByRound(championshipStandings(slots, [semis], false));
		expect(groups.map((g) => [g.round, rows(g.standings)])).toEqual([
			[2, [["s4", 2, "in"]]],
			[
				1,
				[
					["s2", 1, "in"],
					["s3", 1, "in"],
				],
			],
		]);
	});

	it("names the champion of a complete tournament", () => {
		const rounds = [
			{
				round_number: 1,
				matches: [match("s1", "s4", "s4"), match("s2", "s3", "s2")],
			},
			{ round_number: 2, matches: [match("s2", "s4", "s4")] },
		];
		expect(rows(championshipStandings(slots, rounds, true))).toEqual([
			["s1", 1, "out"],
			["s2", 2, "out"],
			["s3", 1, "out"],
			["s4", 2, "champion"],
		]);
	});
});
