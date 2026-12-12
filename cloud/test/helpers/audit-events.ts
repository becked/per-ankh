// Readers of the `events` rows that tournament audit logging writes, for the
// tests that check what an action logged.

import { env } from "cloudflare:test";

export interface AdminEventRow {
	event_type: string;
	user_id: string | null;
	metadata: string | null;
}

// The user's tournament_admin rows, oldest first.
export async function adminEventsForUser(
	userId: string,
): Promise<AdminEventRow[]> {
	const res = await env.SHARE_DB.prepare(
		`SELECT event_type, user_id, metadata FROM events
		 WHERE event_type = 'tournament_admin' AND user_id = ?
		 ORDER BY id ASC`,
	)
		.bind(userId)
		.all<AdminEventRow>();
	return res.results ?? [];
}

export function metadataOf(rows: AdminEventRow[]): Record<string, unknown>[] {
	return rows.map((r) =>
		r.metadata ? (JSON.parse(r.metadata) as Record<string, unknown>) : {},
	);
}

// The metadata of the first row that records `action`.
export function metadataFor(
	rows: AdminEventRow[],
	action: string,
): Record<string, unknown> | undefined {
	return metadataOf(rows).find((meta) => meta.action === action);
}
