import { describe, expect, it } from "vitest";
import {
	firstHandOdds,
	pickGroup,
	promotionPickUnits,
	PROMOTION_PICK_MIN_UNITS,
} from "../../../src/lib/stats/charts/promotion-picks";
import { buildPromotionPicks, type PromotionPickRow } from "./promotion-picks";

function pick(over: Partial<PromotionPickRow> = {}): PromotionPickRow {
	return {
		game_id: "g1",
		player_index: 0,
		unit_type: "UNIT_SLINGER",
		promotion: "PROMOTION_EAGLE_EYE",
		units: 1,
		xml_game_id: null,
		total_turns: 80,
		online_id: null,
		...over,
	};
}

const bySeat = (r: PromotionPickRow) => `${r.game_id}|${r.player_index}`;

describe("buildPromotionPicks", () => {
	it("adds up each unit type apart", () => {
		const picks = buildPromotionPicks(
			[
				pick({ units: 2 }),
				pick({ game_id: "g2" }),
				pick({ promotion: "PROMOTION_WARDEN" }),
				pick({ unit_type: "UNIT_ARCHER" }),
			],
			bySeat,
		);
		expect(picks).toMatchObject([
			{
				unit_type: "UNIT_SLINGER",
				units: 4,
				promotions: [
					{ promotion: "PROMOTION_EAGLE_EYE", units: 3 },
					{ promotion: "PROMOTION_WARDEN", units: 1 },
				],
			},
			{ unit_type: "UNIT_ARCHER", units: 1 },
		]);
	});

	it("counts a game both players uploaded once", () => {
		const [unit] = buildPromotionPicks(
			[
				pick({ xml_game_id: "x" }),
				pick({ xml_game_id: "x", game_id: "g2", total_turns: 90, units: 2 }),
			],
			bySeat,
		);
		expect(unit.units).toBe(2);
	});

	it("widens the range when each person always picks the same promotion", () => {
		const width = (units: (i: number) => [number, number]) => {
			const rows = Array.from({ length: 20 }, (_, i) =>
				["PROMOTION_EAGLE_EYE", "PROMOTION_WARDEN"].map((promotion, k) =>
					pick({ game_id: `g${i}`, promotion, units: units(i)[k] }),
				),
			)
				.flat()
				.filter((r) => r.units > 0);
			const { low, high } = buildPromotionPicks(rows, bySeat)[0].promotions[0];
			return (high ?? 0) - (low ?? 0);
		};
		const same = width((i) => (i % 2 ? [4, 0] : [0, 4]));
		const mixed = width(() => [2, 2]);
		expect(same).toBeGreaterThan(1.5 * mixed);
	});
});

describe("firstHandOdds", () => {
	it("deals a Slinger four of its 19 promotions, one of them a priority one", () => {
		const odds = firstHandOdds("UNIT_SLINGER");
		expect(odds.size).toBe(19);
		expect(odds.get("PROMOTION_EAGLE_EYE")).toBeCloseTo(3 / 18);
		expect(odds.get("PROMOTION_COMBAT1")).toBeCloseTo(
			1 / 3 + (2 / 3) * (3 / 18),
		);
		// It has to hold Eagle Eye first.
		expect(odds.has("PROMOTION_MARKSMAN")).toBe(false);
		// It is a melee promotion.
		expect(odds.has("PROMOTION_STRIKE1")).toBe(false);
	});

	it("adds up to four promotions for every unit that can be promoted", () => {
		for (const unit of ["UNIT_SPEARMAN", "UNIT_CHARIOT", "UNIT_BIREME"]) {
			const total = [...firstHandOdds(unit).values()].reduce((n, p) => n + p);
			expect(total).toBeCloseTo(4);
		}
	});
});

describe("promotionPickUnits", () => {
	const units = PROMOTION_PICK_MIN_UNITS;
	const slinger = {
		unit_type: "UNIT_SLINGER",
		units,
		promotions: [
			{
				promotion: "PROMOTION_EAGLE_EYE",
				units: units / 4,
				low: 0.2,
				high: 0.3,
			},
			{ promotion: "PROMOTION_FOCUS2", units: 1, low: 0, high: 0.1 },
		],
	};

	it("compares each share with a random pick from the first hand", () => {
		const [{ rows }] = promotionPickUnits({ promotionPicks: [slinger] });
		// A random pick from four is Eagle Eye 1 time in 24.
		expect(rows[0]).toMatchObject({
			promotion: "PROMOTION_EAGLE_EYE",
			group: "Far above average",
		});
		expect(rows[0].times).toBeCloseTo(6);
		expect(rows[0].low).toBeCloseTo(0.2 * 24);
	});

	it("lists the promotions nobody took, and no promotion a first hand can't hold", () => {
		const [{ rows }] = promotionPickUnits({ promotionPicks: [slinger] });
		expect(rows).toHaveLength(19);
		expect(rows.find((r) => r.promotion === "PROMOTION_TRACKER")).toMatchObject(
			{
				units: 0,
				times: 0,
			},
		);
		expect(rows.some((r) => r.promotion === "PROMOTION_FOCUS2")).toBe(false);
	});

	it("leaves out a unit type with too few units, and puts the most common first", () => {
		const listed = promotionPickUnits({
			promotionPicks: [
				{ ...slinger, unit_type: "UNIT_ARCHER", units: units - 1 },
				slinger,
				{ ...slinger, unit_type: "UNIT_AXEMAN", units: units + 1 },
			],
		});
		expect(listed.map((u) => u.unit_type)).toEqual([
			"UNIT_AXEMAN",
			"UNIT_SLINGER",
		]);
	});

	it("groups by the number the panel prints", () => {
		expect(pickGroup(1.96)).toBe("Far above average");
		expect(pickGroup(1.94)).toBe("Above average");
		expect(pickGroup(1.26)).toBe("Above average");
		expect(pickGroup(0.66)).toBe("About average");
		expect(pickGroup(0.64)).toBe("Below average");
	});
});
