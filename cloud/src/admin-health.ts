// GET /v1/admin/health: the admin Health tab (issue #461). Two failure reads
// that otherwise take a hand-run query against prod: 5xx responses by route,
// from `security_events`, and refused downloads by game or challenge, from
// `events`. Each is counted over the last 24 hours and the last 7 days, and
// each 5xx row also lists its latest failures.

import { isSiteAdmin, type AdminAuthEnv } from "./admin";
import type { EventsEnv, QueryableD1 } from "./d1";
import type { SecurityEventsEnv } from "./security-events";
import { sessionFromRequest, type SessionEnv } from "./session";
import { cloudCorsHeaders, errorResponse, jsonResponse } from "./util";

export interface AdminHealthEnv
	extends SessionEnv, AdminAuthEnv, EventsEnv, SecurityEventsEnv {
	SHARE_DB: QueryableD1;
	ALLOWED_ORIGINS: string;
}

// The tab's two windows. The longer one is the furthest back either read
// goes, so retention.test.ts holds both tables' retention above it.
export const HEALTH_RECENT_HOURS = 24;
export const HEALTH_WINDOW_HOURS = 7 * 24;

// How many of a group's latest failures are listed under its counts.
export const HEALTH_RECENT_FAILURES = 5;

interface ServerErrorRow {
	route: string;
	status: number;
	error_code: string | null;
	last_24h: number;
	last_7d: number;
	// JSON array of { ts, request_id, path }, newest first.
	recent: string;
}

// 5xx responses by route, status and error code, each with its latest
// failures. A failure's request_id finds its log lines. Filtered on status
// rather than on `reason = 'server_error'`: a route-scoped reason takes
// precedence over the status reasons (resolveSecurityEvent), so a 5xx on the
// dev-login route is recorded under `dev_login_probe`.
//
// `ts` is the tee's `toISOString()`, so the cutoffs are written the same way
// and compare as text. Through the raw binding, outside instrumentD1, so this
// read is not on the access log's d1_ms (see the coverage note in d1.ts).
async function serverErrors(
	db: D1Database,
	now: number,
): Promise<ServerErrorRow[]> {
	const since = (hours: number) =>
		new Date(now - hours * 3_600_000).toISOString();
	const { results } = await db
		.prepare(
			`SELECT route, status, error_code,
			        SUM(CASE WHEN ts >= ? THEN 1 ELSE 0 END) AS last_24h,
			        COUNT(*) AS last_7d,
			        json_group_array(
			          json_object('ts', ts, 'request_id', request_id, 'path', path)
			          ORDER BY recency
			        ) FILTER (WHERE recency <= ?) AS recent
			 FROM (
			   SELECT ts, route, status, request_id,
			          json_extract(meta, '$.error_code') AS error_code,
			          json_extract(meta, '$.raw_path') AS path,
			          ROW_NUMBER() OVER (
			            PARTITION BY route, status, json_extract(meta, '$.error_code')
			            ORDER BY ts DESC, id DESC
			          ) AS recency
			   FROM security_events
			   WHERE status >= 500 AND ts >= ?
			 )
			 GROUP BY route, status, error_code
			 ORDER BY last_7d DESC, last_24h DESC, route, status, error_code`,
		)
		.bind(
			since(HEALTH_RECENT_HOURS),
			HEALTH_RECENT_FAILURES,
			since(HEALTH_WINDOW_HOURS),
		)
		.all<ServerErrorRow>();
	return results;
}

interface RefusedDownloadRow {
	game_id: string | null;
	challenge_id: string | null;
	refused: string;
	last_24h: number;
	last_7d: number;
	joined_game_id: string | null;
	display_name: string | null;
	game_name: string | null;
	user_nation: string | null;
	total_turns: number | null;
	challenge_number: number | null;
	challenge_title: string | null;
}

// Refused downloads by what was downloaded. A refusal is recorded as a
// `download` row with `refused` in its metadata (downloadEventMetadata,
// games.ts): a save download sets `game_id`, a challenge map download puts
// `challenge_id` in the metadata. The joins name each one as it stands now,
// and come back empty once it has been deleted.
async function refusedDownloads(db: D1Database): Promise<RefusedDownloadRow[]> {
	const { results } = await db
		.prepare(
			`SELECT d.game_id, d.challenge_id, d.refused, d.last_24h, d.last_7d,
			        g.game_id AS joined_game_id, g.display_name, g.game_name,
			        g.user_nation, g.total_turns,
			        c.number AS challenge_number, c.title AS challenge_title
			 FROM (
			   SELECT game_id,
			          json_extract(metadata, '$.challenge_id') AS challenge_id,
			          json_extract(metadata, '$.refused') AS refused,
			          SUM(CASE WHEN created_at >= datetime('now', ?) THEN 1 ELSE 0 END)
			            AS last_24h,
			          COUNT(*) AS last_7d
			   FROM events
			   WHERE event_type = 'download'
			     AND created_at >= datetime('now', ?)
			     AND json_extract(metadata, '$.refused') IS NOT NULL
			   GROUP BY game_id, challenge_id, refused
			 ) d
			 LEFT JOIN games g ON g.game_id = d.game_id
			 LEFT JOIN challenges c ON c.challenge_id = d.challenge_id
			 ORDER BY d.last_7d DESC, d.last_24h DESC, d.game_id, d.challenge_id,
			          d.refused`,
		)
		.bind(`-${HEALTH_RECENT_HOURS} hours`, `-${HEALTH_WINDOW_HOURS} hours`)
		.all<RefusedDownloadRow>();
	return results;
}

export async function handleAdminHealth(
	request: Request,
	env: AdminHealthEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const session = await sessionFromRequest(env, request);
	if (!(await isSiteAdmin(env, session))) {
		return errorResponse("Not found", 404, cors, "NOT_FOUND");
	}

	// Two databases, so the two reads are independent.
	const [errors, refused] = await Promise.all([
		serverErrors(env.SECURITY_DB, Date.now()),
		refusedDownloads(env.EVENTS_DB),
	]);

	return jsonResponse(
		{
			server_errors: errors.map((row) => ({
				...row,
				recent: JSON.parse(row.recent) as unknown,
			})),
			refused_downloads: refused.map((row) => ({
				game_id: row.game_id,
				challenge_id: row.challenge_id,
				game:
					row.joined_game_id === null
						? null
						: {
								display_name: row.display_name,
								game_name: row.game_name,
								user_nation: row.user_nation,
								total_turns: row.total_turns,
							},
				// Both columns are NOT NULL, so the join fills both or neither.
				challenge:
					row.challenge_number === null
						? null
						: { number: row.challenge_number, title: row.challenge_title! },
				refused: row.refused,
				last_24h: row.last_24h,
				last_7d: row.last_7d,
			})),
		},
		200,
		cors,
	);
}
