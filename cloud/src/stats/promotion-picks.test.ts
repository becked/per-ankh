import { describe, expect, it } from "vitest";
import {
	PROMOTION_PICK_MIN_GAMES,
	promotionName,
	promotionPickClasses,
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
		...over,
	};
}

describe("buildPromotionPicks", () => {
	it("adds up a class's units, and counts each seat once", () => {
		expect(
			buildPromotionPicks([
				pick({ units: 2 }),
				pick({ unit_type: "UNIT_ARCHER", units: 3 }),
				pick({ player_index: 1 }),
				pick({ promotion: "PROMOTION_HIGHLANDER" }),
				pick({ unit_type: "UNIT_BIREME", promotion: "PROMOTION_GRAPPLER" }),
			]),
		).toEqual([
			{
				unit_class: "Ranged",
				promotions: [
					{ promotion: "PROMOTION_EAGLE_EYE", units: 6, seats: 2 },
					{ promotion: "PROMOTION_HIGHLANDER", units: 1, seats: 1 },
				],
			},
			{
				unit_class: "Water",
				promotions: [{ promotion: "PROMOTION_GRAPPLER", units: 1, seats: 1 }],
			},
		]);
	});

	it("leaves out units that are not military", () => {
		expect(
			buildPromotionPicks([
				pick({ unit_type: "UNIT_WORKER" }),
				pick({ unit_type: "UNIT_SCOUT" }),
				pick({ unit_type: "UNIT_REMOVED_FROM_THE_GAME" }),
			]),
		).toEqual([]);
	});

	it("counts a game both players uploaded once", () => {
		const [ranged] = buildPromotionPicks([
			pick({ xml_game_id: "x", total_turns: 60, units: 5 }),
			pick({ xml_game_id: "x", game_id: "g2", units: 2 }),
		]);
		expect(ranged.promotions).toEqual([
			{ promotion: "PROMOTION_EAGLE_EYE", units: 2, seats: 1 },
		]);
	});
});

describe("promotionPickClasses", () => {
	const enough = PROMOTION_PICK_MIN_GAMES;
	const held = (promotion: string, units: number, seats = enough) => ({
		promotion: `PROMOTION_${promotion}`,
		units,
		seats,
	});

	it("lists the most taken first and names those in too few games", () => {
		const { classes, missing } = promotionPickClasses({
			promotionPicks: [
				{
					unit_class: "Ranged",
					promotions: [
						held("HIGHLANDER", 10),
						held("SWIFT", 50, enough - 1),
						held("EAGLE_EYE", 20),
						held("WARDEN", 12),
					],
				},
				{
					unit_class: "Infantry",
					promotions: [
						held("WARDEN", 9),
						held("HIGHLANDER", 9),
						held("STEADFAST", 9),
					],
				},
			],
		});
		expect(classes.map((c) => c.unit_class)).toEqual(["Infantry", "Ranged"]);
		expect(classes[0].rows.map((r) => promotionName(r.promotion))).toEqual([
			"Highlander",
			"Steadfast",
			"Warden",
		]);
		expect(classes[1].rows.map((r) => r.units)).toEqual([20, 12, 10]);
		expect(classes[1].rows[0].average).toBe(20 / enough);
		expect(classes[1].below).toEqual(["PROMOTION_SWIFT"]);
		expect(missing).toEqual(["Mounted", "Siege", "Water"]);
	});

	it("leaves out a class with fewer than three promotions to list", () => {
		const { classes, missing } = promotionPickClasses({
			promotionPicks: [
				{
					unit_class: "Siege",
					promotions: [
						held("FOCUS1", 30),
						held("COMBAT1", 20),
						held("WARDEN", 10, enough - 1),
					],
				},
			],
		});
		expect(classes).toEqual([]);
		expect(missing).toContain("Siege");
	});
});
