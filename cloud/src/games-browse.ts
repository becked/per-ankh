// GET /v1/games/browse — games across every uploader, as the home feed's
// cards, a page at a time. /games reads it, and so does the header search's
// games group.
//
// `?list=` picks the set:
//
//   * everyone — every public upload, challenge runs left out as they are from
//     home's Recent Games (handlePublicRecentGames). The default.
//   * yours — the viewer's own uploads, private ones included.
//   * both — the two together: every game the viewer can open, less the public
//     challenge runs of other uploaders. The header search reads this one.
//
// A match more than one player uploaded is in the list once per upload.
//
// The search matches a game on its name (the save's own or the owner's
// rename), the uploader's name, or any seat's player name or nation. That is
// the rule the tournament matches page applies to a match's two players
// (matchRowMatchesSearch), applied to every seat. A nation matches on the name
// the app shows for it (nationName): the baked name where the game has one,
// else the token's title-cased words.
//
// Two budgets. A signed-out read spends anon_read per IP, as home's feed does.
// A signed-in read spends game_list_view per account, as the header's players
// search spends its own (handlePublicUserSearch).
//
// Cache: `everyone` is the same body for every caller, so it is stored at the
// edge like home's feed. `yours` and `both` depend on the session and answer
// `private, no-store`.

import { KNOWN_MAP_SCRIPTS } from "../../src/lib/tournament/map-scripts-table";
import type { EventsEnv, QueryableD1 } from "./d1";
import {
	ANON_READS_PER_HOUR,
	assemblePublicGameCards,
	countEventsSince,
	publicGameCardSelectSql,
	type PublicGameCardRow,
} from "./games";
import {
	gameListOrderSql,
	nationsNamedLike,
	noChallengeRunsSql,
	parseGameListQuery,
} from "./games-scope";
import { NATION_NAMES } from "./generated/nation-names";
import { displayNameSql } from "./identity";
import { logError } from "./log";
import { enforceReadRateLimit, type ReadBudget } from "./read-budget";
import { sessionFromRequest, type SessionEnv } from "./session";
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

export const GAMES_BROWSE_PAGE_SIZE = 20;

// Per-account hourly ceiling on signed-in reads. The players search's number
// (PUBLIC_USER_SEARCH_PER_USER_PER_HOUR): the header fires both searches on
// the same keystrokes, so one budget running out before the other would leave
// half a dropdown.
export const GAME_LIST_VIEW_PER_USER_PER_HOUR = 300;

const ANON_READ_BUDGET: ReadBudget = {
	eventType: "anon_read",
	message: "Rate limit exceeded. Try again later.",
	code: "RATE_LIMIT",
};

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
// value is one option, named by its zType (map-scripts-table.ts). Random is a
// value of its own (#119). Any other value that shapes like a map class
// selects the games stored under it, which is none for a value no save
// carries.
function mapClassValues(raw: string | null): string[] | null {
	if (!raw || raw.length > 64 || !/^MAPCLASS_[A-Za-z0-9_]+$/.test(raw)) {
		return null;
	}
	const script = KNOWN_MAP_SCRIPTS.find((s) => s.value === raw);
	return script ? [script.value, ...(script.aliases ?? [])] : [raw];
}

// Older saves store today's Tiny size as MAPSIZE_DUEL, which the game reads
// back as Tiny: Infos.cs `mReplacedXMLTypes.Add("MAPSIZE_DUEL",
// "MAPSIZE_TINY")`. Their maps measure 58 × 58, as Tiny maps do.
const REPLACED_MAP_SIZES: Readonly<Record<string, readonly string[]>> = {
	MAPSIZE_TINY: ["MAPSIZE_DUEL"],
};

// The map_size values a ?size= selects: the size and any older spelling of
// it.
function mapSizeValues(raw: string | null): string[] | null {
	if (!raw || raw.length > 64 || !/^MAPSIZE_[A-Z_]+$/.test(raw)) return null;
	return [raw, ...(REPLACED_MAP_SIZES[raw] ?? [])];
}

function parsePage(raw: string | null): number {
	const n = Number(raw);
	return Number.isInteger(n) && n >= 1 ? n : 1;
}

// The search as one AND-fragment over `g` (games) and `u` (users).
function searchWhere(q: string): { sql: string; binds: string[] } {
	const like = `%${escapeLikeValue(q).toLowerCase()}%`;
	// A nation whose name is its token matches on the token's words. The
	// others match on their baked name, through the token list.
	const ownNamed = Object.keys(NATION_NAMES);
	const namedHits = nationsNamedLike(q);
	const tokenWords =
		ownNamed.length > 0
			? `(ps.nation NOT IN (${ownNamed.map(() => "?").join(", ")})
			    AND LOWER(REPLACE(SUBSTR(ps.nation, 8), '_', ' ')) LIKE ? ESCAPE '\\')`
			: `LOWER(REPLACE(SUBSTR(ps.nation, 8), '_', ' ')) LIKE ? ESCAPE '\\'`;
	const namedClause =
		namedHits.length > 0
			? ` OR ps.nation IN (${namedHits.map(() => "?").join(", ")})`
			: "";
	return {
		sql: ` AND (LOWER(g.game_name) LIKE ? ESCAPE '\\'
		        OR LOWER(g.display_name) LIKE ? ESCAPE '\\'
		        OR LOWER(${displayNameSql("u")}) LIKE ? ESCAPE '\\'
		        OR EXISTS (SELECT 1 FROM player_summaries ps
		                   WHERE ps.game_id = g.game_id
		                     AND (LOWER(ps.player_name) LIKE ? ESCAPE '\\'
		                          OR ${tokenWords}${namedClause})))`,
		binds: [like, like, like, like, ...ownNamed, like, ...namedHits],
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
			 FROM games g
			 JOIN users u ON g.user_id = u.user_id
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
