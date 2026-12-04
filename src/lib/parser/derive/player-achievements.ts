// Every achievement each player earned in this game. A save records one in
// two places, and which one depends only on whether the platform has been told
// yet:
//
//   - Still queued: <AchievementsUnlocked> under the player
//     (parseAchievementsUnlocked in parsers/player-data.ts). It carries the id
//     and no turn.
//   - Delivered: the REMOVE_ACHIEVEMENT_UNLOCKED action takes the id off the
//     queue and, when the platform accepted it, pushes a GameLogType.ACHIEVEMENT
//     line to that player's PermanentLogList (`Game.handleAction`,
//     Game.cs:16807). The line carries a turn and no id, only the rendered
//     "Achievement Unlocked: {title}" in the awarding client's language.
//     achievementFromLogText reads the id back from the title.
//
// Both mean the game awarded it in this game. Neither means a first unlock: one
// player in test-data/saves/ logs ACHIEVEMENT_PLAY_PLAYBYCLOUD in two matches.
// Only a seat human at the time is awarded one (`Game.isValidAchievement`,
// Game.cs:15639). A seat the AI took over later keeps what its human earned:
// one network seat across the corpus does, with 5 rows logged on turns 26-52
// and AIControlledToTurn set when the save was written.
//
// Measured over test-data/saves/: 730 queued ids and 303 log lines. 297 lines
// resolve to an id. Five name a title the current text no longer carries
// ("Won with No Undo", "Became the Explorer"), written by an older game build,
// and one is a Russian title two achievements share; those six are dropped. An
// id both logged and queued for the same seat (5 across the corpus) keeps the
// log's turn.

import {
	ACHIEVEMENT_IDS,
	ACHIEVEMENT_LOG_TITLES,
} from "../../generated/achievement-log-titles.js";
import type { EventLog } from "../parsers/events.js";
import type { AchievementUnlocked } from "../parsers/player-data.js";
import type { PlayerAchievementInfo } from "../types.js";
import { strCmp } from "./_helpers.js";

// The id an achievement log line names, or null when no language's title
// table holds its title.
export function achievementFromLogText(text: string): string | null {
	for (const { prefix, titles } of ACHIEVEMENT_LOG_TITLES) {
		if (!text.startsWith(prefix)) continue;
		const title = text.slice(prefix.length).trim();
		if (Object.hasOwn(titles, title)) return ACHIEVEMENT_IDS[titles[title]];
	}
	return null;
}

export function derivePlayerAchievements(
	unlocked: AchievementUnlocked[],
	eventLogs: EventLog[],
): PlayerAchievementInfo[] {
	const earned = new Map<string, PlayerAchievementInfo>();
	const keyOf = (player: number, achievement: string): string =>
		`${player}\x01${achievement}`;

	// The log first, so its turn is the one a queued duplicate meets. A seat can
	// log the same id twice (2 seats across the corpus); the earlier turn wins.
	for (const log of eventLogs) {
		if (log.logType !== "ACHIEVEMENT" || log.description === null) continue;
		const achievement = achievementFromLogText(log.description);
		if (achievement === null) continue;
		const key = keyOf(log.playerXmlId, achievement);
		const prev = earned.get(key);
		if (prev?.turn != null && prev.turn <= log.turn) continue;
		earned.set(key, {
			player_xml_id: log.playerXmlId,
			achievement,
			turn: log.turn,
		});
	}

	for (const q of unlocked) {
		const key = keyOf(q.playerXmlId, q.achievement);
		if (earned.has(key)) continue;
		earned.set(key, {
			player_xml_id: q.playerXmlId,
			achievement: q.achievement,
			turn: null,
		});
	}

	// By seat, then in the order they were earned, with the queued ids (no
	// turn) after the logged ones.
	return [...earned.values()].sort(
		(a, b) =>
			a.player_xml_id - b.player_xml_id ||
			(a.turn === b.turn
				? 0
				: a.turn === null
					? 1
					: b.turn === null
						? -1
						: a.turn - b.turn) ||
			strCmp(a.achievement, b.achievement),
	);
}
