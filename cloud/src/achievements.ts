// GET /v1/users/:user_id/achievements — the profile's Achievements tab.
//
// Every achievement the user earned on the seat they claimed, across the games
// the profile's scope selector covers, with how many of those games earned it
// and the first one that did. "Earned" is the parser's: queued or delivered in
// that game (src/lib/parser/derive/player-achievements.ts). The rows come from
// player_achievements (migration 0063), so a game parsed before 2.32.0
// contributes none until it is reparsed.
//
// The corpus is the one the Overview, Games and Stats tabs read: the user's
// uploads under buildUserScopeWhere, so a visitor sees what the public games
// earned and the owner sees their private ones too. The seat is the uploader's
// (uploaderPlayerIndexSql), the one the Stats tab's "uploader" focal set
// reads. An observer upload has no such seat and contributes nothing.

import {
	buildUserScopeWhere,
	parseScopeParam,
	uploaderPlayerIndexSql,
} from "./games-scope";
import { sessionFromRequest, type SessionEnv } from "./session";
import { cloudCorsHeaders, errorResponse, jsonResponse } from "./util";
import type { QueryableD1 } from "./d1";

export interface UserAchievementsEnv extends SessionEnv {
	SHARE_DB: QueryableD1;
	ALLOWED_ORIGINS: string;
}

// The game an achievement was first earned in. Raw title fields, formatted
// client-side by formatGameTitle, as the screenshot payloads send them.
export interface AchievementFirstGame {
	game_id: string;
	game_name: string | null;
	display_name: string | null;
	user_nation: string | null;
	total_turns: number;
	save_date: string | null;
	// The turn the game logged it; null when the save still held it queued.
	turn: number | null;
}

export interface EarnedAchievement {
	achievement: string;
	game_count: number;
	first: AchievementFirstGame;
}

interface EarnedRow extends AchievementFirstGame {
	achievement: string;
	game_count: number;
}

// The rows the tab reads: each achievement the uploader's seat earned, in the
// user's games that `scopeClause` (a buildUserScopeWhere fragment) admits.
// Aliases the games `g` and the achievements `pa`, and binds the user id
// ahead of the clause's own binds. The scope fragment names bare games
// columns, so it filters a games-only subquery before anything is joined to
// it.
//
// Shared with the profile's has_achievements flag (users.ts), so the flag and
// this payload apply one rule. The flag can't hide a tab that has rows, or
// show one that is empty under every scope.
export function earnedRowsSql(scopeClause: string): string {
	return `(SELECT game_id, game_name, display_name, user_nation,
	                total_turns, save_date
	           FROM games WHERE user_id = ?${scopeClause}) g
	   JOIN player_achievements pa
	     ON pa.game_id = g.game_id
	    AND pa.player_index = ${uploaderPlayerIndexSql("g")}`;
}

export async function handleUserAchievements(
	userId: string,
	request: Request,
	env: UserAchievementsEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);

	const user = await env.SHARE_DB.prepare(
		"SELECT user_id FROM users WHERE user_id = ?",
	)
		.bind(userId)
		.first<{ user_id: string }>();
	if (!user) return errorResponse("User not found", 404, cors, "NOT_FOUND");

	const session = await sessionFromRequest(env, request);
	const scope = parseScopeParam(new URL(request.url).searchParams.get("scope"));
	const { clause, binds } = buildUserScopeWhere({
		scope,
		viewerOwnsTarget: session?.data.user_id === userId,
	});

	// "First" is by save date: the date the game was played, which is the
	// order an achievement was earned in. A game with no save date sorts last.
	const rows = await env.SHARE_DB.prepare(
		`WITH earned AS (
		   SELECT pa.achievement, pa.turn,
		          g.game_id, g.game_name, g.display_name, g.user_nation,
		          g.total_turns, g.save_date,
		          COUNT(*) OVER (PARTITION BY pa.achievement) AS game_count,
		          ROW_NUMBER() OVER (
		            PARTITION BY pa.achievement
		            ORDER BY g.save_date IS NULL, g.save_date, g.game_id
		          ) AS rn
		     FROM ${earnedRowsSql(clause)}
		 )
		 SELECT achievement, game_count, game_id, game_name, display_name,
		        user_nation, total_turns, save_date, turn
		   FROM earned
		  WHERE rn = 1
		  ORDER BY achievement`,
	)
		.bind(userId, ...binds)
		.all<EarnedRow>();

	const achievements: EarnedAchievement[] = (rows.results ?? []).map((r) => ({
		achievement: r.achievement,
		game_count: r.game_count,
		first: {
			game_id: r.game_id,
			game_name: r.game_name,
			display_name: r.display_name,
			user_nation: r.user_nation,
			total_turns: r.total_turns,
			save_date: r.save_date,
			turn: r.turn,
		},
	}));
	return jsonResponse({ achievements }, 200, cors);
}
