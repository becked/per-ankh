import { describe, expect, it } from "vitest";
import {
	WONDER_MIN_GAMES,
	wonderBuildOrder,
	wonderGroups,
	type WonderRow,
} from "../../../src/lib/stats/charts/wonders";

function row(over: Partial<WonderRow> = {}): WonderRow {
	return {
		wonder: "IMPROVEMENT_PYRAMIDS",
		culture_prereq: "CULTURE_WEAK",
		eligible: 100,
		built: 50,
		first_games: 100,
		first_rate: 0.5,
		first_low: 0.4,
		first_high: 0.6,
		wins: 25,
		win_rate: 0.5,
		win_low: 0.37,
		win_high: 0.63,
		median_turn: 40,
		p25_turn: 30,
		p75_turn: 50,
		...over,
	};
}

describe("wonderBuildOrder", () => {
	const order = (first_low: number, first_high: number) =>
		wonderBuildOrder(row({ first_low, first_high }));

	it("reads the label from the whole range", () => {
		expect(order(0.71, 0.9)).toBe("Usually first");
		expect(order(0.51, 0.9)).toBe("Often first");
		expect(order(0.1, 0.49)).toBe("Often later");
		expect(order(0.1, 0.29)).toBe("Usually later");
	});

	it("gives no clear order while the range touches 50%", () => {
		expect(order(0.49, 0.69)).toBe("No clear order");
		expect(order(0.5, 0.7)).toBe("No clear order");
		expect(order(0.3, 0.5)).toBe("No clear order");
	});

	it("gives no label to a wonder built often but never compared", () => {
		// Builds from games with no wonder pool count, and add no comparison.
		expect(
			wonderBuildOrder(
				row({
					built: 40,
					first_games: 0,
					first_rate: null,
					first_low: null,
					first_high: null,
				}),
			),
		).toBeNull();
	});

	it("gives no label under the minimum games", () => {
		const s = { first_low: 0.8, first_high: 1 };
		expect(wonderBuildOrder(row({ ...s, first_games: WONDER_MIN_GAMES }))).toBe(
			"Usually first",
		);
		expect(
			wonderBuildOrder(row({ ...s, first_games: WONDER_MIN_GAMES - 1 })),
		).toBeNull();
	});
});

describe("wonderGroups", () => {
	it("orders levels as the game unlocks them, and unranked wonders last", () => {
		const groups = wonderGroups([
			row({
				wonder: "IMPROVEMENT_COLOSSEUM",
				culture_prereq: "CULTURE_LEGENDARY",
			}),
			row({ wonder: "IMPROVEMENT_ORACLE", first_games: 1, first_rate: 1 }),
			row({ wonder: "IMPROVEMENT_ZIGGURAT", first_rate: 0.4 }),
			row({ first_rate: 0.6 }),
		]);
		expect(groups.map((g) => g.level)).toEqual([
			"CULTURE_WEAK",
			"CULTURE_LEGENDARY",
		]);
		expect(groups[0].rows.map((r) => r.wonder)).toEqual([
			"IMPROVEMENT_PYRAMIDS",
			"IMPROVEMENT_ZIGGURAT",
			"IMPROVEMENT_ORACLE",
		]);
	});
});
