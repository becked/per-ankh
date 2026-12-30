import { describe, expect, it } from "vitest";
import {
	AVERAGE_PICK_RATE,
	TECH_PICK_MIN_OFFERS,
	pickLevel,
	techPickRows,
} from "../../../src/lib/stats/charts/tech-picks";
import { bonusCardTech } from "../../../src/lib/utils/game-names";
import {
	buildTechPicks,
	dedupeTechDraws,
	type TechDrawRow,
} from "./tech-picks";

function draw(over: Partial<TechDrawRow> = {}): TechDrawRow {
	return {
		game_id: "g1",
		player_index: 0,
		tech: "TECH_TRAPPING",
		drawn: 4,
		taken: 1,
		xml_game_id: null,
		total_turns: 80,
		online_id: null,
		...over,
	};
}

const bySeat = (r: TechDrawRow) => `${r.game_id}|${r.player_index}`;

describe("dedupeTechDraws", () => {
	it("keeps a seat's rows from the upload with more turns", () => {
		const short = [
			draw({ xml_game_id: "x", total_turns: 60 }),
			draw({ xml_game_id: "x", total_turns: 60, tech: "TECH_DRAMA" }),
		];
		const long = [
			draw({ xml_game_id: "x", game_id: "g2" }),
			draw({ xml_game_id: "x", game_id: "g2", tech: "TECH_DRAMA" }),
		];
		expect(dedupeTechDraws([...short, ...long])).toEqual(long);
		expect(dedupeTechDraws([...long, ...short])).toEqual(long);
	});

	it("keeps both seats, and the lower game id when the turns are equal", () => {
		const rows = [
			draw({ xml_game_id: "x", game_id: "g2" }),
			draw({ xml_game_id: "x", game_id: "g1" }),
			draw({ xml_game_id: "x", game_id: "g1", player_index: 1 }),
		];
		expect(dedupeTechDraws(rows)).toEqual(rows.slice(1));
	});

	it("keeps games that have no id of their own apart", () => {
		const rows = [draw(), draw({ game_id: "g2" })];
		expect(dedupeTechDraws(rows)).toEqual(rows);
	});
});

describe("buildTechPicks", () => {
	it("adds up hands, takes and seats", () => {
		const [row] = buildTechPicks(
			[draw(), draw({ game_id: "g2", drawn: 6, taken: 0 })],
			bySeat,
			() => 30,
		);
		expect(row).toMatchObject({
			tech: "TECH_TRAPPING",
			drawn: 10,
			taken: 1,
			rate: 0.1,
			seats: 2,
			seats_taken: 1,
			median_turn: 30,
		});
	});

	it("takes the turn only from seats that took the card", () => {
		const turns: Record<string, number | undefined> = {
			g1: 20,
			g2: 30,
			g3: 90,
		};
		const rows = [
			draw(),
			draw({ game_id: "g2" }),
			draw({ game_id: "g3", taken: 0 }),
			draw({ game_id: "g4" }),
		];
		expect(
			buildTechPicks(rows, bySeat, (r) => turns[r.game_id])[0].median_turn,
		).toBe(25);
		expect(
			buildTechPicks(rows, bySeat, () => undefined)[0].median_turn,
		).toBeNull();
	});

	it("widens the range when each person always chooses the same way", () => {
		// 20 games of 5 hands. Half the people always take the card.
		const rows = Array.from({ length: 20 }, (_, i) =>
			draw({ game_id: `g${i}`, drawn: 5, taken: i % 2 ? 5 : 0 }),
		);
		const mixed = rows.map((r, i) => ({ ...r, taken: i % 2 ? 2 : 3 }));
		const width = (input: TechDrawRow[]) => {
			const [r] = buildTechPicks(input, bySeat, () => 30);
			expect(r.rate).toBe(0.5);
			return (r.high ?? 0) - (r.low ?? 0);
		};
		expect(width(rows)).toBeGreaterThan(1.8 * width(mixed));
	});

	it("gives a range at 0% and 100%", () => {
		for (const taken of [0, 5]) {
			const [row] = buildTechPicks(
				[draw({ drawn: 5, taken }), draw({ game_id: "g2", drawn: 5, taken })],
				bySeat,
				() => 30,
			);
			expect((row.high ?? 0) - (row.low ?? 0)).toBeGreaterThan(0.2);
		}
	});
});

describe("techPickRows", () => {
	const pick = (tech: string, rate: number, drawn = TECH_PICK_MIN_OFFERS) => ({
		tech,
		drawn,
		taken: Math.round(rate * drawn),
		rate,
		low: null,
		high: null,
		seats: 50,
		seats_taken: 20,
		median_turn: 57,
	});

	it("splits techs from bonus cards, sorts them, and drops rare cards", () => {
		const rows = techPickRows({
			techPicks: [
				pick("TECH_DRAMA", 0.06),
				pick("TECH_DRAMA_BONUS_SETTLER", 0.57),
				pick("TECH_SOVEREIGNTY", 0.52),
				pick("TECH_TRAPPING", 0.9, TECH_PICK_MIN_OFFERS - 1),
			],
		});
		expect(rows.techs.map((r) => [r.tech, r.level])).toEqual([
			["TECH_SOVEREIGNTY", "Usually taken"],
			["TECH_DRAMA", "Rarely taken"],
		]);
		expect(rows.bonusCards.map((r) => r.tech)).toEqual([
			"TECH_DRAMA_BONUS_SETTLER",
		]);
	});

	it("takes the level from the printed percentage", () => {
		expect(pickLevel(0.299)).toBe("Often taken");
		expect(pickLevel(0.294)).toBe("Sometimes taken");
		expect(pickLevel(0.495)).toBe("Usually taken");
		expect(pickLevel(0.149)).toBe("Sometimes taken");
		expect(pickLevel(AVERAGE_PICK_RATE)).toBe("Sometimes taken");
		expect(pickLevel(0)).toBe("Rarely taken");
	});
});

describe("bonusCardTech", () => {
	it("names the tech a bonus card belongs to", () => {
		expect(bonusCardTech("TECH_DRAMA_BONUS_SETTLER")).toBe("TECH_DRAMA");
		expect(bonusCardTech("TECH_SOVEREIGNITY_BONUS_CIVICS")).toBe(
			"TECH_SOVEREIGNTY",
		);
		expect(bonusCardTech("TECH_DRAMA")).toBeNull();
		expect(bonusCardTech("TECH_RESOURCE_EXOTIC_FUR_BONUS")).toBeNull();
		expect(bonusCardTech("TECH_HOPLITE_BONUS")).toBeNull();
	});
});
