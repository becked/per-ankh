// GET /v1/games/:id/momentum-summary: where a game's momentum summary stands
// (issue #406).
//
// GET /v1/games/:id starts an attempt after its response is built, so the
// view that starts one cannot show it. That response carries
// `momentum_summary_pending` instead, and game detail's momentum chart
// (GameMomentum.svelte) polls this route until the summary is stored, the
// attempt fails, or the waitUntil limit passes ($lib/momentum-summary/limits).
// It reads the games row and the summary row and never the blob, so a poll is
// one D1 read.
//
// Signed-in only. Only a signed-in view starts an attempt, so a signed-out
// caller never has one to wait for. Visibility is the game read's: the owner,
// or any signed-in user once the game is public.

import type { GamesEnv } from "../games";
import {
	ceilingFrom,
	enforceReadRateLimit,
	type ReadBudget,
} from "../read-budget";
import { sessionFromRequest } from "../session";
import { cloudCorsHeaders, errorResponse, jsonResponse } from "../util";
import {
	storedSummary,
	SUMMARY_COLUMNS_SQL,
	SUMMARY_JOIN_SQL,
	type SummaryColumns,
} from "./store";

// Its own budget rather than a share of `anon_read`, which meters non-owner
// reads of the game itself. This route is signed-in only and is polled after
// a game view, so on `anon_read` the polling would spend the budget of the
// game pages. A view that starts an attempt polls at most 14 times and usually
// once, and only until the summary is stored, so 600 is at least 40 such views
// an hour.
//
// The default only. Read the effective ceiling with
// momentumSummaryViewPerHour().
export const MOMENTUM_SUMMARY_VIEW_PER_HOUR = 600;

export function momentumSummaryViewPerHour(env: GamesEnv): number {
	return ceilingFrom(
		env.MOMENTUM_SUMMARY_VIEW_PER_HOUR,
		MOMENTUM_SUMMARY_VIEW_PER_HOUR,
		"MOMENTUM_SUMMARY_VIEW_PER_HOUR",
	);
}

const STATUS_BUDGET: ReadBudget = {
	eventType: "momentum_summary_view",
	message: "Rate limit exceeded. Try again later.",
	code: "RATE_LIMIT_MOMENTUM_SUMMARY",
};

/** The summary row's status, or "none" when the game has no row. */
export type MomentumSummaryStatus = "none" | "pending" | "done" | "failed";

export async function handleMomentumSummaryStatus(
	gameId: string,
	request: Request,
	env: GamesEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);

	// Before the budget, so a signed-out caller spends nothing.
	const session = await sessionFromRequest(env, request);
	if (!session) {
		return errorResponse("Unauthorized", 401, cors, "UNAUTHORIZED");
	}

	// Charged before the lookup, as the game's other sub-resource reads are.
	const limited = await enforceReadRateLimit(
		env,
		request,
		cors,
		STATUS_BUDGET,
		momentumSummaryViewPerHour(env),
	);
	if (limited) return limited;

	const row = await env.SHARE_DB.prepare(
		`SELECT g.user_id, g.is_public, ${SUMMARY_COLUMNS_SQL}
		 FROM games g
		 ${SUMMARY_JOIN_SQL}
		 WHERE g.game_id = ?`,
	)
		.bind(gameId)
		.first<{ user_id: string; is_public: number } & SummaryColumns>();
	if (!row) return errorResponse("Not found", 404, cors, "NOT_FOUND");
	if (row.user_id !== session.data.user_id && row.is_public !== 1) {
		return errorResponse("Forbidden", 403, cors, "FORBIDDEN");
	}

	const status = (row.summary_status ?? "none") as MomentumSummaryStatus;
	const summary = storedSummary(row);
	return jsonResponse({ status, ...(summary ? { summary } : {}) }, 200, cors);
}
