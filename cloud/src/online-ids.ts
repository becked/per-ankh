// OnlineID-to-user linking. Populated implicitly from upload-modal picker
// selections (see games.ts handleGameUpload step "Auto-link OnlineIDs").
// Read by the picker before each upload to pre-check matching humans.
//
// The read-side rules built on the links live here too: which account an id
// resolves to (UNAMBIGUOUS_ONLINE_ID_OWNERS_SQL), when an id on a seat is
// evidence for that seat (onlineIdIsSeatEvidenceSql), and which account a seat
// of a match resolves to (SEAT_OWNERS_SQL), which ranks a link against the
// other evidence for a seat. Here rather than in games-scope.ts beside the
// other shared fragments, because that module's imports are types so that
// `scripts/` can import it, and the seat rule reads the link rule.

import {
	cloudCorsHeaders,
	errorResponse,
	getClientIp,
	jsonResponse,
} from "./util";
import { sessionFromRequest } from "./session";
import type { SessionEnv } from "./session";
import { logError } from "./log";
import type { QueryableD1, EventsEnv } from "./d1";
import { noChallengeRunsSql, PLAYED_MATCH_SQL } from "./games-scope";

export interface OnlineIdsEnv extends SessionEnv, EventsEnv {
	SHARE_DB: QueryableD1;
	ALLOWED_ORIGINS: string;
}

// The rows of user_online_ids whose online_id resolves to exactly one account,
// as a subquery yielding (online_id, user_id).
//
// user_online_ids is many-to-many by design (0003: shared account, Discord
// account rebuild) and links are captured implicitly from whichever seat an
// uploader claimed, so an id can name two people without either of them doing
// anything wrong. Crediting both hands one player the other's history, and
// nothing here distinguishes the real owner — the earliest claimant is not the
// likelier one. So an id claimed twice resolves to nobody until the claim path
// sorts it out.
//
// One definition, because every reader must answer it the same way;
// `git grep -n 'UNAMBIGUOUS_ONLINE_ID_OWNERS_SQL'` finds them.
export const UNAMBIGUOUS_ONLINE_ID_OWNERS_SQL = `SELECT uo.online_id, uo.user_id
	   FROM user_online_ids uo
	  WHERE NOT EXISTS (
	          SELECT 1 FROM user_online_ids amb
	           WHERE amb.online_id = uo.online_id
	             AND amb.user_id <> uo.user_id)`;

// Whether the online id on a seat is evidence of who sat there, as a predicate
// over `games`, `player_summaries` and the id's owner
// (UNAMBIGUOUS_ONLINE_ID_OWNERS_SQL) under the caller's aliases.
//
// The uploader's own id counts only on the seat they claimed. When someone
// opens a finished network or cloud game and saves it again, the new save can
// carry their id on a seat another player played (#575). That is inferred from
// uploads of one match that disagree on a seat's id; the code in the game that
// does it has not been found. No game mode is exempt, because some of those
// saves say NETWORK or LAN.
//
// The cost is an uploader who played but claimed no seat: they are credited
// once they claim it. An id linked to anyone but the uploader still counts.
//
// A reader that joins the owners to a seat applies this too. The rating model
// resolves ids in memory and states the same rule there (ratings/duels.ts).
export function onlineIdIsSeatEvidenceSql(
	games: string,
	seat: string,
	owner: string,
): string {
	return `(${seat}.is_uploader = 1 OR ${owner}.user_id <> ${games}.user_id)`;
}

// The evidence that a human seat of a public upload belongs to an account, as
// rows of (xml_game_id, player_index, user_id, source_rank). One arm per
// source, ranked by how directly the evidence speaks about this seat.
//
//   1. The uploader's claimed seat. An explicit act: a signed-in user picked
//      that seat in the upload modal and said "this is me".
//   2. An online id that resolves to exactly one account. The link behind it
//      was itself made by a claim, of some seat in some upload (captureOnlineIds
//      above), and carried over to this one. The uploader's own id is left out
//      on a seat they did not claim (onlineIdIsSeatEvidenceSql above, #575).
//      An id carried by two human seats of one upload resolves neither of them
//      (#377): it names two seats, so it cannot say which of them the account
//      sat in.
//   3. A completed tournament match's seat mapping. One admin selection that
//      nothing checks against the save (#263) and Edit result cannot repair
//      (#264), so it fills only seats that no player-made evidence reaches,
//      which is mostly an observer upload of players who have never uploaded.
//
// The tournament arm is spelled once per slot rather than by a CASE over the
// seat index, so a mapping that names one index for both slots is two accounts
// on one seat, which resolves it to nobody below, rather than the first slot's
// account by the order of the CASE.
//
// Public uploads only, which is the visibility rule the played-games board
// states (stats/handlers.ts): a claim in a private upload would otherwise
// publish that its uploader sat in the match. Challenge runs are out because
// no reader counts them as games played (noChallengeRunsSql, games-scope.ts).
function tournamentSeatEvidenceSql(slot: "a" | "b"): string {
	return `SELECT g.xml_game_id, ps.player_index, m.slot_${slot}_user_id AS user_id, 3 AS source_rank
	     FROM tournament_matches m
	     JOIN games g ON g.game_id = m.game_id
	     JOIN player_summaries ps
	       ON ps.game_id = m.game_id AND ps.player_index = m.slot_${slot}_player_index
	    WHERE ${PLAYED_MATCH_SQL}
	      AND m.slot_${slot}_user_id IS NOT NULL
	      AND ps.is_human = 1
	      AND g.is_public = 1
	      AND ${noChallengeRunsSql("g")}`;
}

const SEAT_OWNER_EVIDENCE_SQL = `SELECT g.xml_game_id, ps.player_index, g.user_id, 1 AS source_rank
	     FROM games g
	     JOIN player_summaries ps ON ps.game_id = g.game_id
	    WHERE ps.is_uploader = 1
	      AND ps.is_human = 1
	      AND g.is_public = 1
	      AND ${noChallengeRunsSql("g")}
	   UNION ALL
	   SELECT g.xml_game_id, ps.player_index, uo.user_id, 2 AS source_rank
	     FROM games g
	     JOIN player_summaries ps ON ps.game_id = g.game_id
	     JOIN (${UNAMBIGUOUS_ONLINE_ID_OWNERS_SQL}) uo ON uo.online_id = ps.online_id
	    WHERE ps.is_human = 1
	      AND g.is_public = 1
	      AND ${noChallengeRunsSql("g")}
	      AND ${onlineIdIsSeatEvidenceSql("g", "ps", "uo")}
	      AND NOT EXISTS (
	            SELECT 1 FROM player_summaries twin
	             WHERE twin.game_id = ps.game_id
	               AND twin.player_index <> ps.player_index
	               AND twin.is_human = 1
	               AND twin.online_id = ps.online_id)
	   UNION ALL
	   ${tournamentSeatEvidenceSql("a")}
	   UNION ALL
	   ${tournamentSeatEvidenceSql("b")}`;

/**
 * The account each seat of a match belongs to, as a subquery yielding
 * (xml_game_id, player_index, user_id): one row per resolved seat.
 *
 * Read across every public upload of the match rather than per upload, so
 * every copy of one seat has one owner. Per upload, a seat resolves only in an
 * upload whose own evidence reaches it, which is an upload where its player
 * claimed it when the seat's id is unlinked or claimed twice. An average runs
 * over one upload per match (ONE_UPLOAD_PER_MATCH_SQL, query/catalog.ts), so a
 * per-upload owner would decide whether a seat counts by which upload won the
 * pick.
 *
 * The highest-ranked source that reaches a seat decides it, from any upload.
 * Two different accounts at that rank resolve the seat to nobody, which is the
 * rule UNAMBIGUOUS_ONLINE_ID_OWNERS_SQL applies to an id two accounts claim:
 * crediting both hands one player the other's history. Two uploads claiming
 * one seat for two accounts is the ordinary way to get there, when one of the
 * two picked the wrong seat in the upload modal.
 *
 * `git grep -n 'SEAT_OWNERS_SQL'` finds its readers. It is the seat-owner
 * column of the per-match resolution #375 asks for. The played-games board and
 * the rating model keep their own rules until that issue moves them.
 */
export const SEAT_OWNERS_SQL = `SELECT xml_game_id, player_index, MIN(user_id) AS user_id
	   FROM (
	     SELECT xml_game_id, player_index, user_id, source_rank,
	            MIN(source_rank) OVER (PARTITION BY xml_game_id, player_index) AS top_rank
	       FROM (${SEAT_OWNER_EVIDENCE_SQL}) evidence
	   ) ranked
	  WHERE source_rank = top_rank
	  GROUP BY xml_game_id, player_index
	 HAVING COUNT(DISTINCT user_id) = 1`;

export async function getUserOnlineIds(
	env: Pick<OnlineIdsEnv, "SHARE_DB">,
	userId: string,
): Promise<string[]> {
	const result = await env.SHARE_DB.prepare(
		"SELECT online_id FROM user_online_ids WHERE user_id = ?",
	)
		.bind(userId)
		.all<{ online_id: string }>();
	return (result.results ?? []).map((r) => r.online_id);
}

// Upsert one or more (user_id, online_id) pairs. Bumps last_seen_at on
// existing rows; sets first_seen_at on new ones via the column default.
//
// An empty id is dropped rather than linked. `Player.writeGameXML` writes
// `OnlineID` unconditionally (Player.cs:2446), so a seat that has none
// carries `""` instead of omitting the attribute — 406 of the 2,541
// player_summaries.online_id values in the 2026-10-23 production snapshot are
// `''` and none are NULL, 4 of them on human seats. `""` names nobody, and
// UNAMBIGUOUS_ONLINE_ID_OWNERS_SQL above resolves an id linked by exactly one
// account to that account, so a single `('')` row would credit its owner with
// every public game holding an empty-id human seat.
//
// Filtered here, not at the call sites: this is the field's one write path,
// and its callers disagreed before. The upload path tested the id and
// handleGamePatch's correction did not.
export async function captureOnlineIds(
	env: Pick<OnlineIdsEnv, "SHARE_DB">,
	userId: string,
	onlineIds: string[],
): Promise<void> {
	const ids = onlineIds.filter((id) => id !== "");
	if (ids.length === 0) return;
	const stmt = env.SHARE_DB.prepare(
		`INSERT INTO user_online_ids (user_id, online_id)
		 VALUES (?, ?)
		 ON CONFLICT(user_id, online_id) DO UPDATE SET last_seen_at = datetime('now')`,
	);
	const batch = ids.map((id) => stmt.bind(userId, id));
	await env.SHARE_DB.batch(batch);
}

export async function handleListOnlineIds(
	request: Request,
	env: OnlineIdsEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);

	const session = await sessionFromRequest(env, request);
	if (!session) {
		return errorResponse("Unauthorized", 401, cors, "UNAUTHORIZED");
	}

	const onlineIds = await getUserOnlineIds(env, session.data.user_id);
	return jsonResponse({ online_ids: onlineIds }, 200, cors);
}

// DELETE /v1/users/me/online-ids/:online_id — remove a user's manually-managed
// link. Idempotent — returns 204 whether or not the row existed (DELETE on a
// missing row is a no-op the user doesn't need to know about). Composite
// primary key (user_id, online_id) ensures only the caller's own row is
// touched. Re-uploading a save where the same online_id appears will
// auto-relink it via captureOnlineIds.
export async function handleRemoveOnlineId(
	onlineId: string,
	request: Request,
	env: OnlineIdsEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);

	const session = await sessionFromRequest(env, request);
	if (!session) {
		return errorResponse("Unauthorized", 401, cors, "UNAUTHORIZED");
	}

	const result = await env.SHARE_DB.prepare(
		"DELETE FROM user_online_ids WHERE user_id = ? AND online_id = ?",
	)
		.bind(session.data.user_id, onlineId)
		.run();

	// Only audit when a row was actually removed. The endpoint is
	// idempotent (no-op DELETEs return 204) so UI retries don't pollute
	// the trail. The events table is internal D1 — `online_id` in
	// metadata is NOT shipped to the log sinks (PII deny-list).
	const changes = result.meta?.changes ?? 0;
	if (changes > 0) {
		try {
			await env.EVENTS_DB.prepare(
				`INSERT INTO events (event_type, user_id, ip_address, metadata)
				 VALUES ('online_id_remove', ?, ?, ?)`,
			)
				.bind(
					session.data.user_id,
					getClientIp(request),
					JSON.stringify({ online_id: onlineId }),
				)
				.run();
		} catch (e) {
			logError("audit_event_log_failed", e, {
				event_type: "online_id_remove",
			});
		}
	}

	return new Response(null, { status: 204, headers: cors });
}
