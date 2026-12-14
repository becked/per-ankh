// The mercenary event derivation, which lives in the SvelteKit tree at
// src/lib/parser/derive/mercenary-events.ts. Here rather than beside the
// module for the reason free-specialists.test.ts gives: the frontend has no
// test runner, and the module touches no Worker bundle.
//
// The input is save XML run through the real parsers, shaped on what the
// saves in test-data/saves/ carry: a taken offer, a declined one, and both
// accept options of a two-option event recorded for one seat (2 of the 160
// seat-event pairs there). The corpus itself is gitignored and holds other
// players' names, so the shapes are restated here rather than read from it.
// A unit class resolves from the seat's techs, given as completed_techs rows.
import { describe, expect, it } from "vitest";
import {
	BONUS_UNIT_CLASSES,
	MERCENARY_EVENTS,
} from "../../src/lib/generated/mercenary-events";
import { UNIT_STATS } from "../../src/lib/generated/unit-stats";
import { deriveMercenaryEvents } from "../../src/lib/parser/derive/mercenary-events";
import {
	parseEventOptionsChosen,
	parseEventStories,
} from "../../src/lib/parser/parsers/events";
import { parseSaveXml } from "../../src/lib/parser/parse-xml";

type TechRow = Parameters<typeof deriveMercenaryEvents>[2][number];

function derive(
	players: string,
	techs: TechRow[] = [],
): ReturnType<typeof deriveMercenaryEvents> {
	const root = parseSaveXml(`<Root>${players}</Root>`);
	return deriveMercenaryEvents(
		parseEventStories(root),
		parseEventOptionsChosen(root),
		techs,
	);
}

const tech = (
	player_id: number,
	name: string,
	completed_turn: number,
): TechRow => ({ player_id, tech: name, completed_turn });

describe("deriveMercenaryEvents", () => {
	it("reads a taken offer, a declined one, and two accept options of one event", () => {
		const rows = derive(`
			<Player ID="0">
				<AllEventStoryTurn>
					<EVENTSTORY_MERCENARY_CHARIOT>31</EVENTSTORY_MERCENARY_CHARIOT>
					<EVENTSTORY_RAID_MERCENARIES>44</EVENTSTORY_RAID_MERCENARIES>
					<EVENTSTORY_HARVEST_LUXURY_OR_UTILITY>39</EVENTSTORY_HARVEST_LUXURY_OR_UTILITY>
				</AllEventStoryTurn>
				<PlayerEventStoryTurn>
					<P.0.EVENTSTORY_MERCENARY_CHARIOT>31</P.0.EVENTSTORY_MERCENARY_CHARIOT>
				</PlayerEventStoryTurn>
				<PlayerEventStoryOption>
					<P.0.EVENTOPTION_MERCENARY_CHARIOT />
					<P.0.EVENTOPTION_RAID_MERCENARIES_1 />
					<P.0.EVENTOPTION_RAID_MERCENARIES_0 />
				</PlayerEventStoryOption>
			</Player>
			<Player ID="1">
				<AllEventStoryTurn>
					<EVENTSTORY_MERCENARY_AXEMAN>20</EVENTSTORY_MERCENARY_AXEMAN>
				</AllEventStoryTurn>
				<PlayerEventStoryOption>
					<P.1.EVENTOPTION_MERCENARY_NO />
				</PlayerEventStoryOption>
			</Player>`);

		expect(rows).toEqual([
			{
				player_xml_id: 0,
				event: "EVENTSTORY_MERCENARY_CHARIOT",
				turn: 31,
				taken: true,
				unit_type: "UNIT_CHARIOT",
				unit_class: null,
				units: 1,
			},
			// In the event's option order, not the option set's.
			{
				player_xml_id: 0,
				event: "EVENTSTORY_RAID_MERCENARIES",
				turn: 44,
				taken: true,
				unit_type: "UNIT_HORSE_ARCHER",
				unit_class: null,
				units: 1,
			},
			{
				player_xml_id: 0,
				event: "EVENTSTORY_RAID_MERCENARIES",
				turn: 44,
				taken: true,
				unit_type: "UNIT_HORSEMAN",
				unit_class: null,
				units: 1,
			},
			{
				player_xml_id: 1,
				event: "EVENTSTORY_MERCENARY_AXEMAN",
				turn: 20,
				taken: false,
				unit_type: "UNIT_AXEMAN",
				unit_class: null,
				units: 0,
			},
		]);
	});

	it("reads the choice from any of the option sets, the legacy tribe name included", () => {
		const rows = derive(`
			<Player ID="2">
				<AllEventStoryTurn>
					<EVENTSTORY_RELIGIOUS_MERCENARIES>60</EVENTSTORY_RELIGIOUS_MERCENARIES>
					<EVENTSTORY_UNIQUE_UNIT_SALE_GAULS>72</EVENTSTORY_UNIQUE_UNIT_SALE_GAULS>
				</AllEventStoryTurn>
				<ReligionEventStoryOption>
					<RELIGION_JUDAISM.EVENTOPTION_RELIGIOUS_MERCENARIES_YES />
				</ReligionEventStoryOption>
				<BarbarianEventStoryOption>
					<TRIBE_GAULS.EVENTOPTION_ELITE_GAESATA_YES />
				</BarbarianEventStoryOption>
			</Player>`);

		expect(rows).toEqual([
			// A unit-class grant with no polearm tech: the class's first unit.
			{
				player_xml_id: 2,
				event: "EVENTSTORY_RELIGIOUS_MERCENARIES",
				turn: 60,
				taken: true,
				unit_type: "UNIT_SPEARMAN",
				unit_class: "BONUSUNITCLASS_POLEARM_INFANTRY",
				units: 1,
			},
			{
				player_xml_id: 2,
				event: "EVENTSTORY_UNIQUE_UNIT_SALE_GAULS",
				turn: 72,
				taken: true,
				unit_type: "UNIT_GAESATA_2",
				unit_class: null,
				units: 1,
			},
		]);
	});

	it("names no unit for an offer not taken whose event has two accept options", () => {
		const rows = derive(`
			<Player ID="0">
				<AllEventStoryTurn>
					<EVENTSTORY_TRIBAL_MERCENARIES>15</EVENTSTORY_TRIBAL_MERCENARIES>
				</AllEventStoryTurn>
			</Player>`);

		expect(rows).toEqual([
			{
				player_xml_id: 0,
				event: "EVENTSTORY_TRIBAL_MERCENARIES",
				turn: 15,
				taken: false,
				unit_type: null,
				unit_class: null,
				units: 0,
			},
		]);
	});

	it("resolves a unit class from the techs the seat had by the event's turn", () => {
		const religious = (taken: boolean) => `
			<Player ID="0">
				<AllEventStoryTurn>
					<EVENTSTORY_RELIGIOUS_MERCENARIES>60</EVENTSTORY_RELIGIOUS_MERCENARIES>
				</AllEventStoryTurn>
				<ReligionEventStoryOption>
					${taken ? "<RELIGION_JUDAISM.EVENTOPTION_RELIGIOUS_MERCENARIES_YES />" : ""}
				</ReligionEventStoryOption>
			</Player>`;
		const unitOf = (techs: TechRow[], taken = true) =>
			derive(religious(taken), techs)[0].unit_type;

		expect(unitOf([tech(0, "TECH_INFANTRY_SQUARE", 59)])).toBe("UNIT_PIKEMAN");
		// A tech from the event's own turn counts.
		expect(unitOf([tech(0, "TECH_INFANTRY_SQUARE", 60)])).toBe("UNIT_PIKEMAN");
		expect(unitOf([tech(0, "TECH_INFANTRY_SQUARE", 61)])).toBe("UNIT_SPEARMAN");
		// Another seat's tech does not.
		expect(unitOf([tech(1, "TECH_INFANTRY_SQUARE", 10)])).toBe("UNIT_SPEARMAN");
		// An offer not taken names the unit it offered.
		expect(unitOf([tech(0, "TECH_INFANTRY_SQUARE", 59)], false)).toBe(
			"UNIT_PIKEMAN",
		);
	});

	it("passes over a unit whose tech is missing for a later one of higher priority", () => {
		const holyLand = `
			<Player ID="0">
				<AllEventStoryTurn>
					<EVENTSTORY_PROTECT_THE_HOLY_LAND_US>80</EVENTSTORY_PROTECT_THE_HOLY_LAND_US>
				</AllEventStoryTurn>
				<PlayerEventStoryOption>
					<P.0.EVENTOPTION_PROTECT_THE_HOLY_LAND_US_OPTION_1 />
				</PlayerEventStoryOption>
			</Player>`;
		const unitOf = (techs: TechRow[]) => derive(holyLand, techs)[0].unit_type;

		// getBonusUnitType starts from the first unit without checking its tech.
		expect(unitOf([])).toBe("UNIT_WARRIOR");
		expect(
			unitOf([tech(0, "TECH_STEEL", 30), tech(0, "TECH_BATTLELINE", 50)]),
		).toBe("UNIT_MACEMAN");
		expect(unitOf([tech(0, "TECH_COHORTS", 70)])).toBe("UNIT_SWORDSMAN");
	});

	it("reads a firing only from AllEventStoryTurn", () => {
		// A character's EventStoryTurn keys by the bare zType too, and is the
		// character's history rather than the seat's offer.
		const rows = derive(`
			<Player ID="0" />
			<Character ID="7" Player="0">
				<EventStoryTurn>
					<EVENTSTORY_MERCENARY_CHARIOT>31</EVENTSTORY_MERCENARY_CHARIOT>
				</EventStoryTurn>
			</Character>`);

		expect(rows).toEqual([]);
	});
});

describe("MERCENARY_EVENTS", () => {
	it("leaves out an event whose grant goes to the other player", () => {
		expect(MERCENARY_EVENTS.EVENTSTORY_KUSH_CONTACT_EGYPT).toBeUndefined();
	});

	it("names an inline option the way the game generates it", () => {
		expect(MERCENARY_EVENTS.EVENTSTORY_UNIQUE_UNIT_SALE_MAURYA.options).toEqual(
			[
				{
					option: "EVENTOPTION_UNIQUE_UNIT_SALE_MAURYA_0",
					unit_type: "UNIT_ASSAULT_ELEPHANT",
					unit_class: null,
					units: 1,
				},
			],
		);
	});

	it("lists units with a UNIT_STATS entry for every class an option grants", () => {
		for (const { options } of Object.values(MERCENARY_EVENTS)) {
			for (const { unit_class } of options) {
				if (unit_class == null) continue;
				for (const { unit_type } of BONUS_UNIT_CLASSES[unit_class]) {
					expect(UNIT_STATS[unit_type], unit_type).toBeDefined();
				}
			}
		}
	});

	it("reads the unit's own plural in a linked title", () => {
		expect(MERCENARY_EVENTS.EVENTSTORY_MERCENARY_AXEMAN.title).toBe(
			"Mercenary Axemen",
		);
	});
});
