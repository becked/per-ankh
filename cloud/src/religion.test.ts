// The Religion tab's parser fields and its pure shaping, which live in the
// SvelteKit tree (src/lib/parser/, src/lib/game-detail/religion.ts). Here for
// the reason victory-points.test.ts gives: cloud/ is the only package in the
// repo with a test runner.
//
// The input is save XML run through the real parsers, in the shapes the saves
// in test-data/saves/ carry. The corpus is gitignored and holds other players'
// names, so the shapes are restated here rather than read from it.
import { describe, expect, it } from "vitest";
import { deriveGameReligions } from "../../src/lib/parser/derive/game-religions";
import { parseEventLogs } from "../../src/lib/parser/parsers/events";
import { parseFamilies } from "../../src/lib/parser/parsers/families";
import { parsePlayers } from "../../src/lib/parser/parsers/players";
import { parseReligions } from "../../src/lib/parser/parsers/religions";
import { parseSaveXml } from "../../src/lib/parser/parse-xml";
import {
	religionCityGroups,
	theologyRows,
} from "../../src/lib/game-detail/religion";
import type { CityInfo } from "../../src/lib/types/CityInfo";

// A THEOLOGY_ESTABLISHED row as the game writes it, its player link in the
// text and nowhere else.
function theologyLog(
	religion: string,
	theology: string,
	turn: number,
	player: number | null,
	form = "HELP_SELECT_PLAYER",
): string {
	const link =
		player != null
			? `&lt;link="HELP_LINK,${form},${player}"&gt;Rome&lt;/link&gt;`
			: "Rome";
	return `<LogData>
		<Text>Theology established by ${link}</Text>
		<Type>THEOLOGY_ESTABLISHED</Type>
		<Data1>${religion}</Data1>
		<Data2>${theology}</Data2>
		<Data3 />
		<Turn>${turn}</Turn>
	</LogData>`;
}

const GAME = `<Game>
	<ReligionFounded><RELIGION_JUDAISM>20</RELIGION_JUDAISM></ReligionFounded>
	<ReligionFounder><RELIGION_JUDAISM>0</RELIGION_JUDAISM></ReligionFounder>
	<ReligionHolyCity><RELIGION_JUDAISM>4</RELIGION_JUDAISM></ReligionHolyCity>
	<ReligionTheology><RELIGION_JUDAISM.THEOLOGY_MYTHOLOGY /></ReligionTheology>
</Game>`;

function parse(players: string) {
	const root = parseSaveXml(`<Root>${GAME}${players}</Root>`);
	const parsedPlayers = parsePlayers(root, null);
	return {
		players: parsedPlayers,
		families: parseFamilies(root),
		religions: deriveGameReligions(
			parseReligions(root),
			parsedPlayers,
			parseEventLogs(root),
		),
	};
}

describe("deriveGameReligions", () => {
	it("keeps the holy city and dedupes each player's copy of a theology log", () => {
		// Every player gets a copy. Player 1's copy carries the link in the
		// older HELP_PLAYER form, and player 0's carries none, so the player
		// comes from the copy that has it.
		const { religions } = parse(`
			<Player ID="0" Name="a" Nation="NATION_ROME">
				<PermanentLogList>
					${theologyLog("RELIGION_JUDAISM", "THEOLOGY_LEGALISM", 30, null)}
					${theologyLog("RELIGION_JUDAISM", "THEOLOGY_MYTHOLOGY", 41, 0)}
				</PermanentLogList>
			</Player>
			<Player ID="1" Name="b" Nation="NATION_EGYPT">
				<PermanentLogList>
					${theologyLog("RELIGION_JUDAISM", "THEOLOGY_LEGALISM", 30, 1, "HELP_PLAYER")}
					${theologyLog("RELIGION_JUDAISM", "THEOLOGY_MYTHOLOGY", 41, 0)}
				</PermanentLogList>
			</Player>`);

		expect(religions).toHaveLength(1);
		expect(religions[0].holy_city_xml_id).toBe(4);
		expect(religions[0].theologies).toEqual(["THEOLOGY_MYTHOLOGY"]);
		expect(religions[0].theology_history).toEqual([
			{ theology: "THEOLOGY_LEGALISM", turn: 30, player_xml_id: 1 },
			{ theology: "THEOLOGY_MYTHOLOGY", turn: 41, player_xml_id: 0 },
		]);
	});
});

describe("parser religion fields", () => {
	it("reads StateReligionChangeCount and each family's religion", () => {
		const { players, families } = parse(`
			<Player ID="0" Name="a" Nation="NATION_ROME">
				<StateReligion>RELIGION_JUDAISM</StateReligion>
				<StateReligionChangeCount>2</StateReligionChangeCount>
				<FamilyHeadID>
					<FAMILY_FABIUS>10</FAMILY_FABIUS>
					<FAMILY_VALERIUS>11</FAMILY_VALERIUS>
				</FamilyHeadID>
				<FamilyReligion>
					<FAMILY_FABIUS>RELIGION_JUDAISM</FAMILY_FABIUS>
				</FamilyReligion>
			</Player>`);

		expect(players[0].stateReligionChangeCount).toBe(2);
		expect(families.map((f) => [f.familyName, f.religion]).sort()).toEqual([
			["FAMILY_FABIUS", "RELIGION_JUDAISM"],
			["FAMILY_VALERIUS", null],
		]);
	});
});

describe("theologyRows", () => {
	const base = {
		religion_name: "RELIGION_ZOROASTRIANISM",
		founded_turn: 10,
		founder_nation: null,
	};

	it("marks an entry replaced when a later theology of its tier follows", () => {
		// The shape one save in test-data/saves/ holds: Redemption, replaced by
		// Enlightenment, then established again.
		const rows = theologyRows({
			...base,
			theologies: ["THEOLOGY_MYTHOLOGY", "THEOLOGY_REDEMPTION"],
			theology_history: [
				{ theology: "THEOLOGY_MYTHOLOGY", turn: 33, player_xml_id: 0 },
				{ theology: "THEOLOGY_REDEMPTION", turn: 66, player_xml_id: 0 },
				{ theology: "THEOLOGY_ENLIGHTENMENT", turn: 104, player_xml_id: 1 },
				{ theology: "THEOLOGY_REDEMPTION", turn: 116, player_xml_id: 0 },
			],
		});
		expect(rows.map((r) => [r.theology, r.tier, r.turn, r.replaced])).toEqual([
			["THEOLOGY_MYTHOLOGY", 1, 33, false],
			["THEOLOGY_REDEMPTION", 3, 66, true],
			["THEOLOGY_ENLIGHTENMENT", 3, 104, true],
			["THEOLOGY_REDEMPTION", 3, 116, false],
		]);
	});

	it("leaves a theology the bake doesn't know unreplaced", () => {
		const rows = theologyRows({
			...base,
			theologies: ["THEOLOGY_NEWER_A", "THEOLOGY_NEWER_B"],
			theology_history: [
				{ theology: "THEOLOGY_NEWER_A", turn: 40, player_xml_id: 0 },
				{ theology: "THEOLOGY_NEWER_B", turn: 60, player_xml_id: 0 },
			],
		});
		expect(rows.map((r) => [r.theology, r.tier, r.replaced])).toEqual([
			["THEOLOGY_NEWER_A", null, false],
			["THEOLOGY_NEWER_B", null, false],
		]);
	});

	it("falls back to the current list on a blob without the history", () => {
		const rows = theologyRows({
			...base,
			theologies: ["THEOLOGY_DUALISM", "THEOLOGY_MYTHOLOGY"],
		});
		expect(rows.map((r) => [r.theology, r.tier, r.turn])).toEqual([
			["THEOLOGY_MYTHOLOGY", 1, null],
			["THEOLOGY_DUALISM", 2, null],
		]);
	});
});

describe("religionCityGroups", () => {
	const city = (
		city_id: number,
		owner: number | null,
		religions: string[],
		tribe: string | null = null,
	): CityInfo =>
		({
			city_id,
			city_name: `CITYNAME_${city_id}`,
			owner_nation: owner != null ? "NATION_ROME" : null,
			owner_player_xml_id: owner,
			tribe,
			founded_turn: city_id,
			religions,
		}) as CityInfo;

	it("groups by owner in player order, tribe-held cities last", () => {
		const groups = religionCityGroups(
			"RELIGION_JUDAISM",
			[
				city(1, 0, ["RELIGION_JUDAISM"]),
				city(2, 1, ["RELIGION_JUDAISM"]),
				city(3, null, ["RELIGION_JUDAISM"], "TRIBE_GAULS"),
				city(4, 1, ["RELIGION_JUDAISM", "RELIGION_PAGAN_ROME"]),
				city(5, 0, ["RELIGION_PAGAN_ROME"]),
			],
			[1, 0],
		);
		expect(
			groups.map((g) => [g.playerId, g.tribe, g.cities.map((c) => c.city_id)]),
		).toEqual([
			[1, null, [2, 4]],
			[0, null, [1]],
			[null, "TRIBE_GAULS", [3]],
		]);
	});
});
