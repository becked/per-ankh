// GET /v1/games/browse — games across every uploader, as the home feed's
// cards, a page at a time. `git grep -n 'browseGames('` finds its readers.
//
// `?list=` picks the set:
//
//   * everyone — every public upload, challenge runs left out as they are from
//     home's Recent Games (handlePublicRecentGames). The default.
//   * yours — the viewer's own uploads, private ones included.
//   * both — the two together: every game the viewer can open, less the public
//     challenge runs of other uploaders.
//
// A match more than one player uploaded is in the list once per upload.
//
// The search matches a game on its name (the save's own or the owner's
// rename), the uploader's name, or any seat's player name or nation. A nation
// matches on the name the app shows for it, as on the tournament matches page
// (matchRowMatchesSearch), or on its token's words (nationSearchSql).
//
// Two budgets. A signed-out read spends anon_read per IP, as home's feed does.
// A signed-in read spends game_list_view per account, as the header's players
// search spends its own (handlePublicUserSearch).
//
// Cache: `everyone` is the same body for every caller, so it is stored at the
// edge like home's feed. `yours` and `both` depend on the session and answer
// `private, no-store`.
//
// GET /v1/users/me/latest-public-game is here too: the caller's newest public
// game, as the same card. It spends the same per-account budget.

import type { EventsEnv, QueryableD1 } from "./d1";
import {
	ANON_READ_BUDGET,
	ANON_READS_PER_HOUR,
	assemblePublicGameCards,
	countEventsSince,
	PUBLIC_GAME_CARD_FROM_SQL,
	publicGameCardSelectSql,
	type PublicGameCardRow,
} from "./games";
import {
	compositionGameIdsSql,
	gameListOrderSql,
	nationSearchSql,
	noChallengeRunsSql,
	parseGameListQuery,
} from "./games-scope";
import { displayNameSql } from "./identity";
import { logError } from "./log";
import { enforceReadRateLimit } from "./read-budget";
import { sessionFromRequest, type SessionEnv } from "./session";
import { scriptSpellings } from "./tournament/canonical-maps";
import {
	cloudCorsHeaders,
	errorResponse,
	escapeLikeValue,
	jsonResponse,
} from "./util";

export interface GamesBrowseEnv extends SessionEnv, EventsEnv {
	SHARE_DB: QueryableD1;
	ALLOWED_ORIGINS: string;
}

const GAMES_BROWSE_PAGE_SIZE = 20;

// Per-account hourly ceiling on signed-in reads. Every signed-in read spends
// it, such as a /games page load or a header search. A signed-in home load
// spends two: its games list and its latest public game. The number is the players
// search's (PUBLIC_USER_SEARCH_PER_USER_PER_HOUR), but the two budgets do not
// run out together: the players search spends nothing below two characters,
// and page loads spend this one too. Once it is spent, /games answers 429 and
// the header dropdown shows its players without its games.
export const GAME_LIST_VIEW_PER_USER_PER_HOUR = 300;

// The orders the page offers: newest first (the default), oldest first, most
// turns, fewest turns.
const BROWSE_SORTS = [
	"date_desc",
	"date_asc",
	"turns_desc",
	"turns_asc",
] as const;

type BrowseList = "everyone" | "yours" | "both";

function parseList(raw: string | null): BrowseList | null {
	if (raw === null || raw === "everyone") return "everyone";
	if (raw === "yours" || raw === "both") return raw;
	return null;
}

// The map_class values a ?map= selects. A script stored under more than one
// value is one option, named by its zType (scriptSpellings). Random is a value
// of its own (#119). Any other value that shapes like a map class selects the
// games stored under it, which is none for a value no save carries.
function mapClassValues(raw: string | null): string[] | null {
	if (!raw || raw.length > 64 || !/^MAPCLASS_[A-Za-z0-9_]+$/.test(raw)) {
		return null;
	}
	return scriptSpellings(raw);
}

// Older saves store today's Tiny size as MAPSIZE_DUEL, which the game reads
// back as Tiny: Infos.SetReplacedInfoTypes (Infos.cs:484) maps MAPSIZE_DUEL to
// MAPSIZE_TINY.
const REPLACED_MAP_SIZES: Readonly<Record<string, readonly string[]>> = {
	MAPSIZE_TINY: ["MAPSIZE_DUEL"],
};

// The map_size values a ?size= selects: the size and any older spelling of
// it.
function mapSizeValues(raw: string | null): string[] | null {
	if (!raw || raw.length > 64 || !/^MAPSIZE_[A-Z_]+$/.test(raw)) return null;
	return [raw, ...(REPLACED_MAP_SIZES[raw] ?? [])];
}

// A safe integer, so the offset it makes stays inside SQLite's integer
// range. An offset outside it fails the query rather than returning an empty
// page.
function parsePage(raw: string | null): number {
	const n = Number(raw);
	return Number.isSafeInteger(n) && n >= 1 ? n : 1;
}

// The search as one AND-fragment over `g` (games) and `u` (users).
function searchWhere(q: string): { sql: string; binds: string[] } {
	const like = `%${escapeLikeValue(q).toLowerCase()}%`;
	const nation = nationSearchSql("ps.nation", q);
	return {
		sql: ` AND (LOWER(g.game_name) LIKE ? ESCAPE '\\'
		        OR LOWER(g.display_name) LIKE ? ESCAPE '\\'
		        OR LOWER(${displayNameSql("u")}) LIKE ? ESCAPE '\\'
		        OR EXISTS (SELECT 1 FROM player_summaries ps
		                   WHERE ps.game_id = g.game_id
		                     AND (LOWER(ps.player_name) LIKE ? ESCAPE '\\'
		                          OR ${nation.sql})))`,
		binds: [like, like, like, like, ...nation.binds],
	};
}

// The per-account budget, counted before any DB work and recorded
// fire-and-forget, in the order handlePublicUserSearch keeps.
async function spendAccountBudget(
	env: GamesBrowseEnv,
	userId: string,
	cors: Record<string, string>,
): Promise<Response | null> {
	const count = await countEventsSince(
		env.EVENTS_DB,
		"game_list_view",
		"user_id",
		userId,
	);
	if (count >= GAME_LIST_VIEW_PER_USER_PER_HOUR) {
		return errorResponse(
			"Rate limit exceeded. Try again later.",
			429,
			cors,
			"RATE_LIMIT_GAME_LIST",
		);
	}
	env.EVENTS_DB.prepare(
		`INSERT INTO events (event_type, user_id) VALUES ('game_list_view', ?)`,
	)
		.bind(userId)
		.run()
		.catch((e: unknown) => {
			logError("audit_event_log_failed", e, {
				event_type: "game_list_view",
				user_id: userId,
			});
		});
	return null;
}

export async function handleGameBrowse(
	request: Request,
	env: GamesBrowseEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const session = await sessionFromRequest(env, request);
	const params = new URL(request.url).searchParams;

	const list = parseList(params.get("list"));
	if (list === null) {
		return errorResponse("Invalid list", 400, cors, "INVALID_LIST");
	}
	const userId = session?.data.user_id ?? null;
	if (list !== "everyone" && userId === null) {
		return errorResponse("Unauthorized", 401, cors, "UNAUTHORIZED");
	}

	const limited =
		userId !== null
			? await spendAccountBudget(env, userId, cors)
			: await enforceReadRateLimit(
					env,
					request,
					cors,
					ANON_READ_BUDGET,
					ANON_READS_PER_HOUR,
				);
	if (limited) return limited;

	const { q, nation, sort } = parseGameListQuery(params);
	const mapClasses = mapClassValues(params.get("map"));
	const mapSizes = mapSizeValues(params.get("size"));
	const mode = params.get("mode");
	// Null for a value that names no game mode, which filters nothing.
	const modeGameIds = mode === null ? null : compositionGameIdsSql(mode);
	const page = parsePage(params.get("page"));

	const publicSet = `(g.is_public = 1 AND ${noChallengeRunsSql("g")})`;
	let where = publicSet;
	const binds: (string | number)[] = [];
	// userId is non-null for these two: checked above.
	if (list === "yours" && userId !== null) {
		where = "g.user_id = ?";
		binds.push(userId);
	} else if (list === "both" && userId !== null) {
		where = `(${publicSet} OR g.user_id = ?)`;
		binds.push(userId);
	}
	if (q !== null) {
		const search = searchWhere(q);
		where += search.sql;
		binds.push(...search.binds);
	}
	if (nation !== null) {
		// Any seat, where the profile's Games tab filters on the uploader's own.
		where += ` AND EXISTS (SELECT 1 FROM player_summaries ps
		                       WHERE ps.game_id = g.game_id AND ps.nation = ?)`;
		binds.push(nation);
	}
	if (mapClasses !== null) {
		where += ` AND g.map_class IN (${mapClasses.map(() => "?").join(", ")})`;
		binds.push(...mapClasses);
	}
	if (mapSizes !== null) {
		where += ` AND g.map_size IN (${mapSizes.map(() => "?").join(", ")})`;
		binds.push(...mapSizes);
	}
	if (modeGameIds !== null) where += ` AND g.game_id IN (${modeGameIds})`;

	const orderBy = gameListOrderSql(sort, {
		prefix: "g.",
		allowed: BROWSE_SORTS,
	});
	const [rows, total] = await Promise.all([
		env.SHARE_DB.prepare(
			`${publicGameCardSelectSql()}
			 WHERE ${where}
			 ORDER BY ${orderBy}
			 LIMIT ? OFFSET ?`,
		)
			.bind(
				...binds,
				GAMES_BROWSE_PAGE_SIZE,
				(page - 1) * GAMES_BROWSE_PAGE_SIZE,
			)
			.all<PublicGameCardRow>(),
		env.SHARE_DB.prepare(
			`SELECT COUNT(*) AS count
			 ${PUBLIC_GAME_CARD_FROM_SQL}
			 WHERE ${where}`,
		)
			.bind(...binds)
			.first<{ count: number }>(),
	]);

	const gameRows = rows.results ?? [];
	const games =
		gameRows.length > 0
			? await assemblePublicGameCards(env.SHARE_DB, gameRows)
			: [];
	const body = {
		games,
		total: total?.count ?? 0,
		page_size: GAMES_BROWSE_PAGE_SIZE,
	};

	if (list !== "everyone") return jsonResponse(body, 200, cors);
	// Home's feed's directive (handlePublicRecentGames): a newly public game
	// reaches the list within a minute at the edge.
	return new Response(JSON.stringify(body), {
		status: 200,
		headers: {
			"Content-Type": "application/json",
			"Cache-Control": "public, max-age=300, s-maxage=60",
			...cors,
			Vary: "Origin",
		},
	});
}

// GET /v1/users/me/latest-public-game — the signed-in viewer's newest public
// game, challenge runs left out, in the order of home's feed. `map_version` is
// the game's `updated_at`, the version its map picture URL carries
// ($lib/map-picture). `latest` is null for a viewer with no such game.
//
// Its own read because the card shape carries neither a game's visibility nor
// its map version.
export async function handleMyLatestPublicGame(
	request: Request,
	env: GamesBrowseEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const session = await sessionFromRequest(env, request);
	if (!session) {
		return errorResponse("Unauthorized", 401, cors, "UNAUTHORIZED");
	}
	const userId = session.data.user_id;
	const limited = await spendAccountBudget(env, userId, cors);
	if (limited) return limited;

	const row = await env.SHARE_DB.prepare(
		`${publicGameCardSelectSql(["g.updated_at"])}
		 WHERE g.user_id = ? AND g.is_public = 1 AND ${noChallengeRunsSql("g")}
		 ORDER BY ${gameListOrderSql("date_desc", { prefix: "g." })}
		 LIMIT 1`,
	)
		.bind(userId)
		.first<PublicGameCardRow & { updated_at: string }>();
	if (!row) return jsonResponse({ latest: null }, 200, cors);
	const [game] = await assemblePublicGameCards(env.SHARE_DB, [row]);
	return jsonResponse(
		{ latest: { game, map_version: row.updated_at } },
		200,
		cors,
	);
}
