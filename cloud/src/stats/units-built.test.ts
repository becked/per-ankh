import { describe, expect, it } from "vitest";
import {
	UNITS_BUILT_MIN_GAMES,
	unitsBuiltRows,
} from "../../../src/lib/stats/charts/units-built";
import { buildUnitsBuilt, type UnitsProducedRow } from "./units-built";

function trained(over: Partial<UnitsProducedRow> = {}): UnitsProducedRow {
	return {
		game_id: "g1",
		player_index: 0,
		unit_type: "UNIT_SLINGER",
		count: 4,
		xml_game_id: null,
		total_turns: 80,
		...over,
	};
}

const everyTech = () => true;

describe("buildUnitsBuilt", () => {
	it("counts the seats with a unit's tech, and those that built it", () => {
		const built = buildUnitsBuilt(
			[
				trained(),
				trained({ player_index: 1, count: 2 }),
				// A seat that trained other units only.
				trained({ game_id: "g2", unit_type: "UNIT_SETTLER" }),
				// A seat without the tech.
				trained({ game_id: "g3", unit_type: "UNIT_SETTLER" }),
			],
			(seat, tech) => tech === "TECH_TRAPPING" && seat.game_id !== "g3",
		);
		expect(built).toEqual([
			{ unit_type: "UNIT_SLINGER", seats: 3, seats_built: 2, units: 6 },
		]);
	});

	it("lists common military units only", () => {
		const units = buildUnitsBuilt([trained()], everyTech).map(
			(u) => u.unit_type,
		);
		expect(units).toContain("UNIT_BIREME");
		expect(units).toContain("UNIT_ONAGER");
		expect(units).not.toContain("UNIT_SETTLER");
		expect(units).not.toContain("UNIT_HOPLITE");
		expect(units).not.toContain("UNIT_CARAVAN");
	});

	it("counts a game both players uploaded once", () => {
		const built = buildUnitsBuilt(
			[
				trained({ xml_game_id: "x", total_turns: 60, count: 9 }),
				trained({ xml_game_id: "x", game_id: "g2", count: 5 }),
			],
			everyTech,
		);
		expect(built.find((u) => u.unit_type === "UNIT_SLINGER")).toMatchObject({
			seats: 1,
			units: 5,
		});
	});
});

describe("unitsBuiltRows", () => {
	const min = UNITS_BUILT_MIN_GAMES;
	const unit = (
		type: string,
		seats: number,
		seats_built: number,
		units: number,
	) => ({ unit_type: `UNIT_${type}`, seats, seats_built, units });

	it("lists the most often built first and names those under the limit", () => {
		const { rows, below } = unitsBuiltRows({
			unitsBuilt: [
				unit("ARCHER", min, min / 4, min),
				unit("SLINGER", min * 2, min, min * 3),
				unit("DROMON", min, 0, 0),
				unit("SPEARMAN", min - 1, min - 1, 90),
			],
		});
		expect(rows).toEqual([
			{ unit_type: "UNIT_SLINGER", games: min * 2, share: 0.5, average: 3 },
			{ unit_type: "UNIT_ARCHER", games: min, share: 0.25, average: 4 },
			{ unit_type: "UNIT_DROMON", games: min, share: 0, average: null },
		]);
		expect(below).toEqual(["Spearman"]);
	});
});
