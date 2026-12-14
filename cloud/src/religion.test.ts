// The Religion tab's parser fields, which live in the SvelteKit tree
// (src/lib/parser/). Here for the reason victory-points.test.ts gives: cloud/
// is the only package in the repo with a test runner.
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
