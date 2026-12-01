// `turnPositions`, which lives in the SvelteKit tree at src/lib/turn-order.ts.
//
// Why the test is here and not beside the module: the frontend has no test
// runner, and the module is the one rule both packages read — the Worker's
// `player_summaries.turn_position` and the game page's Settings tab order.
// winning-team.test.ts makes the same reach.
import { describe, expect, it } from "vitest";
import type { RosterSeat } from "../../src/lib/winning-team";
import { turnPositions } from "../../src/lib/turn-order";

const seats = (...teams: Array<number | null | undefined>): RosterSeat[] =>
	teams.map((team_id, player_index) =>
		team_id === undefined ? { player_index } : { player_index, team_id },
	);

const asObject = (m: Map<number, { position: number; count: number }>) =>
	Object.fromEntries(m);

describe("turnPositions", () => {
	it("ranks the seats of a duel", () => {
		expect(asObject(turnPositions(seats(0, 1), "TURNSTYLE_TIGHT"))).toEqual({
			0: { position: 1, count: 2 },
			1: { position: 2, count: 2 },
		});
	});

	it("ranks by player index, not by roster order", () => {
		const roster: RosterSeat[] = [
			{ player_index: 3, team_id: 3 },
			{ player_index: 1, team_id: 1 },
			{ player_index: 2, team_id: 2 },
		];
		expect(asObject(turnPositions(roster, "TURNSTYLE_STRICT"))).toEqual({
			1: { position: 1, count: 3 },
			2: { position: 2, count: 3 },
			3: { position: 3, count: 3 },
		});
	});

	it("gives every seat none under the simultaneous style", () => {
		expect(turnPositions(seats(0, 1), "TURNSTYLE_SIMULTANEOUS").size).toBe(0);
	});

	it("ranks a team game's teams under a style that moves by team", () => {
		// Two teams of two: seats 0 and 2 on team 0, seats 1 and 3 on team 1.
		expect(
			asObject(turnPositions(seats(0, 1, 0, 1), "TURNSTYLE_TEAMS")),
		).toEqual({
			0: { position: 1, count: 2 },
			1: { position: 2, count: 2 },
			2: { position: 1, count: 2 },
			3: { position: 2, count: 2 },
		});
	});

	it("ranks a team game's seats under TURNSTYLE_STRICT, which splits teams", () => {
		expect(
			asObject(turnPositions(seats(0, 1, 0, 1), "TURNSTYLE_STRICT")),
		).toEqual({
			0: { position: 1, count: 4 },
			1: { position: 2, count: 4 },
			2: { position: 3, count: 4 },
			3: { position: 4, count: 4 },
		});
	});

	it("gives a team game with no recorded style none", () => {
		expect(turnPositions(seats(0, 1, 0, 1), null).size).toBe(0);
	});

	it("ranks the seats of a game with no recorded style that is not a team game", () => {
		expect(asObject(turnPositions(seats(0, 1, 2), null))).toEqual({
			0: { position: 1, count: 3 },
			1: { position: 2, count: 3 },
			2: { position: 3, count: 3 },
		});
	});

	it("ranks a two-seat game with no team data by seat", () => {
		expect(
			asObject(turnPositions(seats(undefined, undefined), "TURNSTYLE_STRICT")),
		).toEqual({
			0: { position: 1, count: 2 },
			1: { position: 2, count: 2 },
		});
	});

	it("gives a larger game with no team data none", () => {
		expect(
			turnPositions(seats(undefined, undefined, undefined), "TURNSTYLE_TIGHT")
				.size,
		).toBe(0);
		expect(turnPositions(seats(0, 1, null), "TURNSTYLE_TIGHT").size).toBe(0);
	});
});
