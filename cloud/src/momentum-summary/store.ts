// The `momentum_summaries` table (migration 0064): one row per game, which is
// the claim, the failure record and the text of its momentum summary (issue
// #406). The migration's header says what each column holds. What an attempt
// spends is in the AI ledger (cloud/src/ai-usage.ts), as feature
// `momentum_summary`.
//
// Every write takes a real `D1Database`, as countEventsSince does: EVENTS_DB
// is the only handle that satisfies it, so a replica-eligible SHARE_DB session
// fails to compile instead of reading a claim that a concurrent request has
// already moved (cloud/src/d1.ts).

import type { QueryableD1 } from "../d1";
import type { StoredSummary } from "./summary";

// The first attempt and one retry. A failed attempt is retried by the next
// signed-in view, not within the request.
export const SUMMARY_MAX_ATTEMPTS = 2;

// How old a 'pending' claim has to be before it counts as a cancelled attempt
// and the next view may take it over. Longer than the waitUntil limit
// (WAIT_UNTIL_LIMIT_MS, 30 seconds), after which the attempt cannot still be
// running.
const STALE_CLAIM = "-60 seconds";

export interface SummaryClaim {
	gameId: string;
	parserVersion: string;
	momentumVersion: number;
	promptVersion: number;
	model: string;
}

/**
 * Claim the game for one attempt. Returns the attempt's number, or null when
 * the row is not claimable: done, at SUMMARY_MAX_ATTEMPTS, or pending under
 * another request's claim that is not yet stale.
 *
 * One conditional upsert, so two first views at once make one model call.
 */
export async function claimSummary(
	db: D1Database,
	claim: SummaryClaim,
): Promise<number | null> {
	const row = await db
		.prepare(
			`INSERT INTO momentum_summaries
			   (game_id, status, attempts, parser_version, momentum_version,
			    prompt_version, model)
			 VALUES (?1, 'pending', 1, ?2, ?3, ?4, ?5)
			 ON CONFLICT (game_id) DO UPDATE SET
			   status = 'pending',
			   attempts = momentum_summaries.attempts + 1,
			   last_error = CASE WHEN momentum_summaries.status = 'pending'
			                     THEN 'cancelled'
			                     ELSE momentum_summaries.last_error END,
			   parser_version = excluded.parser_version,
			   momentum_version = excluded.momentum_version,
			   prompt_version = excluded.prompt_version,
			   model = excluded.model,
			   updated_at = datetime('now')
			 WHERE momentum_summaries.attempts < ?6
			   AND (momentum_summaries.status = 'failed'
			        OR (momentum_summaries.status = 'pending'
			            AND momentum_summaries.updated_at < datetime('now', ?7)))
			 RETURNING attempts`,
		)
		.bind(
			claim.gameId,
			claim.parserVersion,
			claim.momentumVersion,
			claim.promptVersion,
			claim.model,
			SUMMARY_MAX_ATTEMPTS,
			STALE_CLAIM,
		)
		.first<{ attempts: number }>();
	return row?.attempts ?? null;
}

// The writes below are guarded on the attempt number, so an attempt that was
// taken over as stale cannot write over the one that took it.

export async function settleSummaryDone(
	db: D1Database,
	gameId: string,
	attempt: number,
	summary: StoredSummary,
): Promise<void> {
	await db
		.prepare(
			`UPDATE momentum_summaries
			 SET status = 'done', headline = ?, points = ?,
			     updated_at = datetime('now')
			 WHERE game_id = ? AND status = 'pending' AND attempts = ?`,
		)
		.bind(summary.headline, JSON.stringify(summary.points), gameId, attempt)
		.run();
}

export async function settleSummaryFailed(
	db: D1Database,
	gameId: string,
	attempt: number,
	reason: string,
): Promise<void> {
	await db
		.prepare(
			`UPDATE momentum_summaries
			 SET status = 'failed', last_error = ?, updated_at = datetime('now')
			 WHERE game_id = ? AND status = 'pending' AND attempts = ?`,
		)
		.bind(reason, gameId, attempt)
		.run();
}

/**
 * Give back a claim whose model call never ran, because the AI ledger refused
 * it (runMetered). The attempt is not counted and nothing is recorded.
 *
 * Only a first claim inserts the row, so attempt 1 is a row this claim
 * created, and it is deleted. A later attempt goes back to the attempt before
 * it, as failed: that attempt either failed, or was cancelled and the claim
 * already recorded 'cancelled' as its reason.
 */
export async function releaseSummaryClaim(
	db: D1Database,
	gameId: string,
	attempt: number,
): Promise<void> {
	await db
		.prepare(
			attempt === 1
				? `DELETE FROM momentum_summaries
				   WHERE game_id = ? AND status = 'pending' AND attempts = ?`
				: `UPDATE momentum_summaries
				   SET status = 'failed', attempts = attempts - 1
				   WHERE game_id = ? AND status = 'pending' AND attempts = ?`,
		)
		.bind(gameId, attempt)
		.run();
}

// ---------- Reading the text ----------

/** The summary columns GET /v1/games/:id joins onto the games row. */
export interface SummaryColumns {
	summary_status: string | null;
	summary_attempts: number | null;
	summary_headline: string | null;
	summary_points: string | null;
}

// The join, as the games-row read in handleGameDetail selects it.
export const SUMMARY_COLUMNS_SQL = `ms.status AS summary_status,
	ms.attempts AS summary_attempts,
	ms.headline AS summary_headline,
	ms.points AS summary_points`;
export const SUMMARY_JOIN_SQL = `LEFT JOIN momentum_summaries ms ON ms.game_id = g.game_id`;

/** The stored summary, or null when there is none to serve. */
export function storedSummary(row: SummaryColumns): StoredSummary | null {
	if (
		row.summary_status !== "done" ||
		row.summary_headline == null ||
		row.summary_points == null
	) {
		return null;
	}
	return {
		headline: row.summary_headline,
		points: JSON.parse(row.summary_points) as StoredSummary["points"],
	};
}

/**
 * Whether a signed-in view should start an attempt. The claim is what
 * decides; this only skips the reads before it for a game that is done or out
 * of attempts.
 */
export function summaryMayBeAttempted(row: SummaryColumns): boolean {
	return (
		row.summary_status == null ||
		(row.summary_status !== "done" &&
			(row.summary_attempts ?? 0) < SUMMARY_MAX_ATTEMPTS)
	);
}

// ---------- The month's games ----------

// The games whose row was written in the current UTC calendar month. For
// `./per-ankh admin momentum-summary status`.
export const SUMMARY_MONTH_TO_DATE_SQL = `SELECT COUNT(*) AS games
FROM momentum_summaries
WHERE updated_at >= strftime('%Y-%m-01 00:00:00', 'now')`;

export interface SummaryMonthRow {
	games: number;
}

// Games with a failed attempt, including one that was cancelled mid-call and
// has not been taken over yet, newest first. For `./per-ankh admin
// momentum-summary failures`.
export const SUMMARY_FAILURES_SQL = `SELECT game_id, status, attempts,
	COALESCE(last_error,
	         CASE WHEN status = 'pending' THEN 'cancelled' END) AS last_error,
	updated_at
FROM momentum_summaries
WHERE last_error IS NOT NULL
   OR (status = 'pending' AND updated_at < datetime('now', '${STALE_CLAIM}'))
ORDER BY updated_at DESC`;

export interface SummaryFailureRow {
	game_id: string;
	status: string;
	attempts: number;
	last_error: string | null;
	updated_at: string;
}

// ---------- Clearing ----------

// For `./per-ankh admin momentum-summary clear`. A cleared game has no row,
// so its next signed-in view starts a new attempt with the attempt count back
// at zero.
//
// A 'pending' row whose claim is not yet stale is never cleared, because its
// model call may still be running. With the row gone, the next view's claim
// would insert attempt 1 again. The running attempt's write is guarded only
// on status and attempt number, so it would land on that new row.
const SUMMARY_CLEARABLE = `NOT (status = 'pending'
	AND updated_at >= datetime('now', '${STALE_CLAIM}'))`;

// The rows a clear would find, by status and by whether it may delete them.
// `gameIdLiteral` is one game's id as a quoted SQL string literal, or null
// for every game.
export function summaryClearCountSql(gameIdLiteral: string | null): string {
	return `SELECT status, ${SUMMARY_CLEARABLE} AS clearable, COUNT(*) AS games
FROM momentum_summaries
${gameIdLiteral == null ? "" : `WHERE game_id = ${gameIdLiteral}`}
GROUP BY status, clearable`;
}

export interface SummaryClearCountRow {
	status: string;
	clearable: number;
	games: number;
}

// The delete. RETURNING gives the games it deleted, so the count reported is
// what this statement did rather than what the count before it saw.
export function summaryClearSql(gameIdLiteral: string | null): string {
	return `DELETE FROM momentum_summaries
WHERE ${SUMMARY_CLEARABLE}${gameIdLiteral == null ? "" : ` AND game_id = ${gameIdLiteral}`}
RETURNING game_id`;
}

// ---------- Re-import ----------

// One stored row, whole. The insert below writes every column, so a column
// added to the table has to be added here too or a re-import would silently
// drop it back to its default.
export interface MomentumSummaryRow {
	game_id: string;
	status: string;
	attempts: number;
	last_error: string | null;
	headline: string | null;
	points: string | null;
	parser_version: string;
	momentum_version: number;
	prompt_version: number;
	model: string;
	created_at: string;
	updated_at: string;
}

// The games row's INSERT OR REPLACE on a re-import fires the cascade, so
// handleGameUpload reads the row first and puts it back in the same batch, as
// it does a game's screenshots (screenshots/reimport.ts). A reparse is a newer
// parse of the same save and does not replace its summary.
export async function loadMomentumSummaryForGame(
	db: QueryableD1,
	gameId: string,
): Promise<MomentumSummaryRow | null> {
	return db
		.prepare(
			`SELECT game_id, status, attempts, last_error, headline, points,
			        parser_version, momentum_version, prompt_version, model,
			        created_at, updated_at
			 FROM momentum_summaries WHERE game_id = ?`,
		)
		.bind(gameId)
		.first<MomentumSummaryRow>();
}

// A plain insert: the cascade has already emptied the row inside the same
// batch. The timestamps are bound rather than defaulted, because updated_at is
// what the stale-claim check and the month's game count read.
export const momentumSummaryInsert = {
	sql: `INSERT INTO momentum_summaries
	        (game_id, status, attempts, last_error, headline, points,
	         parser_version, momentum_version, prompt_version, model,
	         created_at, updated_at)
	      VALUES (?,?,?,?,?,?, ?,?,?,?, ?,?)`,
	bindings: (r: MomentumSummaryRow) => [
		r.game_id,
		r.status,
		r.attempts,
		r.last_error,
		r.headline,
		r.points,
		r.parser_version,
		r.momentum_version,
		r.prompt_version,
		r.model,
		r.created_at,
		r.updated_at,
	],
};
