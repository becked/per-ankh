// Rate-limit scaffolding shared by the budget tests.
//
// A budget is spent by rows in `events`, so a test exhausts one by seeding it
// rather than by making thousands of requests. The insert is a recursive CTE
// because the ceilings run to thousands and SQLite caps bound variables well
// below that.

import { env } from "cloudflare:test";

export type ReadEventType =
	| "anon_read"
	| "tournament_view"
	| "tournament_list_view"
	| "tournament_link_view"
	| "momentum_summary_view";

/** Spend `count` slots of one per-IP budget. */
export async function seedEvents(
	eventType: ReadEventType,
	ip: string,
	count: number,
): Promise<void> {
	await env.SHARE_DB.prepare(
		`INSERT INTO events (event_type, ip_address)
		 WITH RECURSIVE seq(i) AS (
		   SELECT 1 UNION ALL SELECT i + 1 FROM seq WHERE i < ?
		 )
		 SELECT ?, ? FROM seq`,
	)
		.bind(count, eventType, ip)
		.run();
}

// The per-account budgets the helper below seeds.
export type UserEventType = "game_list_view";

/** Spend `count` slots of one per-account budget. */
export async function seedUserEvents(
	eventType: UserEventType,
	userId: string,
	count: number,
): Promise<void> {
	await env.SHARE_DB.prepare(
		`INSERT INTO events (event_type, user_id)
		 WITH RECURSIVE seq(i) AS (
		   SELECT 1 UNION ALL SELECT i + 1 FROM seq WHERE i < ?
		 )
		 SELECT ?, ? FROM seq`,
	)
		.bind(count, eventType, userId)
		.run();
}

/**
 * The metadata of each `download` event whose `column` is `value`. These are
 * the rows the download budget counts.
 */
export async function downloadEvents(
	column: "user_id" | "game_id",
	value: string,
): Promise<unknown[]> {
	const { results } = await env.SHARE_DB.prepare(
		`SELECT metadata FROM events WHERE event_type = 'download' AND ${column} = ?`,
	)
		.bind(value)
		.all<{ metadata: string }>();
	return results.map((r) => JSON.parse(r.metadata));
}

/**
 * getClientIp ignores CF-Connecting-IP unless CF-RAY is present — an untrusted
 * topology collapses to one shared bucket, which would make budget tests
 * interfere — so a request that wants its own bucket must carry both.
 */
export function ipHeaders(ip: string): Record<string, string> {
	return { "CF-Connecting-IP": ip, "CF-RAY": "test-ray" };
}
