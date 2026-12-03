// The AI ledger (cloud/src/ai-usage.ts), for the tests that pin what a model
// call writes to it and what a spent budget refuses.
//
// A file's tests share one database, and the budgets sum every row in it. So a
// test that seeds spend removes it again (withAiSpend), and a test that reads
// rows reads its own user's (aiUsageRows).

import { env } from "cloudflare:test";
import type { AiFeature } from "../../src/ai-usage";

export interface AiUsageRow {
	feature: AiFeature;
	ip_address: string | null;
	input_tokens: number;
	cached_input_tokens: number;
	output_tokens: number;
}

// One account's ledger rows, oldest first.
export async function aiUsageRows(userId: string): Promise<AiUsageRow[]> {
	const rows = await env.SHARE_DB.prepare(
		`SELECT feature, ip_address, input_tokens, cached_input_tokens, output_tokens
		 FROM ai_usage WHERE user_id = ? ORDER BY id`,
	)
		.bind(userId)
		.all<AiUsageRow>();
	return rows.results;
}

// A ledger row written directly. `age` is one SQLite datetime() modifier or
// several, applied to now in order. Returns the row's id.
export async function seedAiUsage(
	feature: AiFeature,
	userId: string,
	age: string | readonly string[],
	inputTokens: number,
): Promise<number> {
	const modifiers = typeof age === "string" ? [age] : age;
	const row = await env.SHARE_DB.prepare(
		`INSERT INTO ai_usage
		   (feature, user_id, ip_address, created_at,
		    input_tokens, cached_input_tokens, output_tokens)
		 VALUES (?, ?, NULL, datetime('now', ${modifiers.map(() => "?").join(", ")}), ?, 0, 0)
		 RETURNING id`,
	)
		.bind(feature, userId, ...modifiers, inputTokens)
		.first<{ id: number }>();
	if (!row) throw new Error("ai_usage seed returned no id");
	return row.id;
}

// Runs `body` with one seeded row of spend in the ledger, and removes the row
// afterwards so the next test starts under budget.
export async function withAiSpend(
	feature: AiFeature,
	age: string,
	inputTokens: number,
	body: () => Promise<void>,
): Promise<void> {
	const id = await seedAiUsage(feature, "seeded-spend", age, inputTokens);
	try {
		await body();
	} finally {
		await env.SHARE_DB.prepare("DELETE FROM ai_usage WHERE id = ?")
			.bind(id)
			.run();
	}
}
