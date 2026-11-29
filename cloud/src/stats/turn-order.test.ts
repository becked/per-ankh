import { describe, expect, it } from "vitest";
import type { GameComposition } from "../games-scope";
import { buildTurnOrder, type TurnOrderSeatRow } from "./turn-order";

const row = (over: Partial<TurnOrderSeatRow>): TurnOrderSeatRow => ({
	game_id: "g1",
	is_winner: 0,
	turn_order: "first",
	victory_type: "VICTORY_POINTS",
	turn_style: "TURNSTYLE_STRICT",
	simultaneous_turns: 0,
	game_mode: "NETWORK",
	...over,
});

// Every fixture game is a duel unless a case says otherwise.
const DUELS: ReadonlyMap<string, GameComposition> = new Map([
	["g1", "duel"],
	["g2", "duel"],
	["g3", "duel"],
]);

describe("buildTurnOrder", () => {
	it("tallies each position's seats and wins, split by victory type", () => {
		const cells = buildTurnOrder(
			[
				row({ game_id: "g1", turn_order: "first", is_winner: 1 }),
				row({ game_id: "g1", turn_order: "last" }),
				row({
					game_id: "g2",
					turn_order: "first",
					victory_type: "VICTORY_CONQUEST",
				}),
				row({
					game_id: "g2",
					turn_order: "last",
					is_winner: 1,
					victory_type: "VICTORY_CONQUEST",
				}),
				row({ game_id: "g3", turn_order: "first", is_winner: 1 }),
				row({ game_id: "g3", turn_order: "last" }),
			],
			new Set(["g1", "g2", "g3"]),
			DUELS,
		);
		expect(cells).toEqual([
			{
				composition: "duel",
				turn_style: "TURNSTYLE_STRICT",
				simultaneous_opening: false,
				position: "first",
				games: 3,
				wins: 2,
				victories: { VICTORY_POINTS: 2 },
			},
			{
				composition: "duel",
				turn_style: "TURNSTYLE_STRICT",
				simultaneous_opening: false,
				position: "last",
				games: 3,
				wins: 1,
				victories: { VICTORY_CONQUEST: 1 },
			},
		]);
	});

	it("leaves out undecided games, which would read as a sweep of losses", () => {
		const cells = buildTurnOrder(
			[row({ game_id: "g1" }), row({ game_id: "g2", is_winner: 1 })],
			new Set(["g2"]),
			DUELS,
		);
		expect(cells.map((c) => [c.games, c.wins])).toEqual([[1, 1]]);
	});

	it("leaves out seats with no position and games with no composition", () => {
		const cells = buildTurnOrder(
			[
				row({ turn_order: null, is_winner: 1 }),
				row({ game_id: "g4", is_winner: 1 }),
			],
			new Set(["g1", "g4"]),
			DUELS,
		);
		expect(cells).toEqual([]);
	});

	it("keys a cell on style and opening, unknowns included", () => {
		const cells = buildTurnOrder(
			[
				row({ turn_style: null, simultaneous_turns: null }),
				row({ simultaneous_turns: 10 }),
				row({ simultaneous_turns: 10, game_mode: "PLAY_BY_CLOUD" }),
			],
			new Set(["g1"]),
			DUELS,
		);
		expect(
			cells.map((c) => [c.turn_style, c.simultaneous_opening, c.games]),
		).toEqual([
			[null, null, 1],
			["TURNSTYLE_STRICT", true, 1],
			["TURNSTYLE_STRICT", false, 1],
		]);
	});
});
