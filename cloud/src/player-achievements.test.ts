// The achievement derivation, which lives in the SvelteKit tree at
// src/lib/parser/derive/player-achievements.ts. Here rather than beside the
// module for the reason free-specialists.test.ts gives: the frontend has no
// test runner, and the module touches no Worker bundle.
//
// The part worth pinning is the log line. It carries no id, only the title in
// the awarding client's language, so these cases hold the language split, the
// `{gt}` decode, and the shared-title refusal against the baked table.
import { describe, expect, it } from "vitest";
import {
	achievementFromLogText,
	derivePlayerAchievements,
} from "../../src/lib/parser/derive/player-achievements";
import type { EventLog } from "../../src/lib/parser/parsers/events";

function log(
	playerXmlId: number,
	turn: number,
	description: string,
	logType = "ACHIEVEMENT",
): EventLog {
	return {
		playerXmlId,
		logType,
		turn,
		description,
		data1: null,
		data2: null,
		data3: null,
	};
}

describe("achievementFromLogText", () => {
	it("reads an English line", () => {
		expect(achievementFromLogText("Achievement Unlocked: No Undo")).toBe(
			"ACHIEVEMENT_VICTORY_NO_UNDO",
		);
	});

	it("reads a Russian line", () => {
		expect(achievementFromLogText("Открыто достижение: Без отмены")).toBe(
			"ACHIEVEMENT_VICTORY_NO_UNDO",
		);
	});

	it("matches a title the text table writes with {gt}", () => {
		expect(
			achievementFromLogText(
				"Achievement Unlocked: Play a Free-For-All Game (>2 Players)",
			),
		).toBe("ACHIEVEMENT_PLAY_FFA");
	});

	it("refuses a title two achievements share in that language", () => {
		// Russian "Могучий" is both COGNOMEN_MIGHTY and COGNOMEN_STRONG.
		expect(achievementFromLogText("Открыто достижение: Могучий")).toBeNull();
	});

	it("refuses a title no current achievement carries", () => {
		expect(
			achievementFromLogText("Achievement Unlocked: Won with No Undo"),
		).toBeNull();
	});

	it("refuses a line in no language's shape", () => {
		expect(achievementFromLogText("No Undo")).toBeNull();
	});
});

describe("derivePlayerAchievements", () => {
	it("merges the queue and the log, one row per seat and id", () => {
		const rows = derivePlayerAchievements(
			[
				{ playerXmlId: 1, achievement: "ACHIEVEMENT_WIN_1V1" },
				// Also logged below: the log's turn wins.
				{ playerXmlId: 0, achievement: "ACHIEVEMENT_VICTORY_NO_UNDO" },
			],
			[
				log(0, 40, "Achievement Unlocked: No Undo"),
				log(0, 12, "Achievement Unlocked: No Undo"),
				log(1, 30, "Achievement Unlocked: Won with No Undo"),
				log(1, 31, "Achievement Unlocked: No Undo", "GOAL_STARTED"),
			],
		);
		expect(rows).toEqual([
			{
				player_xml_id: 0,
				achievement: "ACHIEVEMENT_VICTORY_NO_UNDO",
				turn: 12,
			},
			{ player_xml_id: 1, achievement: "ACHIEVEMENT_WIN_1V1", turn: null },
		]);
	});

	it("orders a seat's rows by turn, queued ids last", () => {
		const rows = derivePlayerAchievements(
			[{ playerXmlId: 0, achievement: "ACHIEVEMENT_WIN_1V1" }],
			[
				log(0, 50, "Achievement Unlocked: No Undo"),
				log(
					0,
					20,
					"Achievement Unlocked: Play a Free-For-All Game (>2 Players)",
				),
			],
		);
		expect(rows.map((r) => [r.achievement, r.turn])).toEqual([
			["ACHIEVEMENT_PLAY_FFA", 20],
			["ACHIEVEMENT_VICTORY_NO_UNDO", 50],
			["ACHIEVEMENT_WIN_1V1", null],
		]);
	});
});
