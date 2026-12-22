// What an Explore ask question reserves and settles in the AI ledger
// (cloud/src/ai-usage.ts), and the count the ask limits read from it
// (query/handlers.ts): questions per account in the last 24 hours, and
// questions per IP and in total in the last hour.
//
// A question is one `ai_usage` row with feature `ask`, however many calls it
// made, so the per-account limit counts questions and a retry is not a second
// one. It is reserved at the most its calls could spend and settled with what
// the replies reported.

import { ASK_MAX_ATTEMPTS, ASK_MAX_OUTPUT_TOKENS } from "./ask";
import type { AiUsage } from "../ai-usage";

function questionsBySourceSql(
	start: "start of month" | "start of day",
): string {
	return `SELECT source, COUNT(*) AS questions
FROM ai_usage
WHERE feature = 'ask' AND created_at >= datetime('now', '${start}')
GROUP BY source
ORDER BY source`;
}

// Questions per `source` since the start of the current UTC month or day.
// SQL strings, as USAGE_SINCE_SQL is (cloud/src/ai-usage.ts), because
// `./per-ankh admin ask status` runs them through wrangler. No limit or
// budget reads the column: a question counts the same wherever it was asked.
export const QUESTIONS_BY_SOURCE_SQL: Record<"month" | "day", string> = {
	month: questionsBySourceSql("start of month"),
	day: questionsBySourceSql("start of day"),
};

export interface QuestionSourceRow {
	// Null on a row written between the migration that added the column and
	// the deploy of the Worker that fills it.
	source: string | null;
	questions: number;
}

// What one call is charged when its usage is unknown: before it runs, after it
// threw, or when its reply reported no input tokens. The eval measured ~9,750
// input tokens on a first call (the derivation in cloud/wrangler.toml). A retry
// reads the first call's input again plus its reply and the refusal, and the
// reply is capped at ASK_MAX_OUTPUT_TOKENS, so 12,000 covers the retry too.
// Every input token is priced as uncached, and the output runs to the cap.
const RESERVED_CALL_USAGE: AiUsage = {
	inputTokens: 12_000,
	cachedInputTokens: 0,
	outputTokens: ASK_MAX_OUTPUT_TOKENS,
};

// What a question is charged before its first call: every attempt at worst
// case. ~$0.012 at the shipped prices.
export const RESERVED_QUESTION_USAGE: AiUsage = {
	inputTokens: RESERVED_CALL_USAGE.inputTokens * ASK_MAX_ATTEMPTS,
	cachedInputTokens: 0,
	outputTokens: RESERVED_CALL_USAGE.outputTokens * ASK_MAX_ATTEMPTS,
};

// A question's usage, summed over its calls. A call that reported no input
// tokens is counted at the reservation: every call reads the prompt, so a zero
// means the reply carried no usage, not that the call was free. Cached tokens
// are a share of input tokens, and a reply that claims more is clamped.
export function settledUsage(calls: readonly AiUsage[]): AiUsage {
	const total: AiUsage = {
		inputTokens: 0,
		cachedInputTokens: 0,
		outputTokens: 0,
	};
	for (const reported of calls) {
		const call = reported.inputTokens > 0 ? reported : RESERVED_CALL_USAGE;
		total.inputTokens += call.inputTokens;
		total.cachedInputTokens += Math.min(
			call.cachedInputTokens,
			call.inputTokens,
		);
		total.outputTokens += call.outputTokens;
	}
	return total;
}

// Questions asked within the window, by one account, by one IP, or by
// everyone (`null`). Takes a real `D1Database`, as countEventsSince does:
// EVENTS_DB is the only handle that satisfies it, so a replica-eligible
// SHARE_DB session fails to compile instead of under-counting
// (cloud/src/d1.ts).
export async function countQuestionsSince(
	db: D1Database,
	scope: { column: "user_id" | "ip_address"; value: string } | null,
	window: "-1 hour" | "-24 hours",
): Promise<number> {
	const row = scope
		? await db
				.prepare(
					`SELECT COUNT(*) AS n FROM ai_usage
					 WHERE feature = 'ask' AND ${scope.column} = ?
					   AND created_at > datetime('now', ?)`,
				)
				.bind(scope.value, window)
				.first<{ n: number }>()
		: await db
				.prepare(
					`SELECT COUNT(*) AS n FROM ai_usage
					 WHERE feature = 'ask' AND created_at > datetime('now', ?)`,
				)
				.bind(window)
				.first<{ n: number }>();
	return row?.n ?? 0;
}
