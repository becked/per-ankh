// The Workers AI ledger and the budgets that read it (issue #413).
//
// Every model call in the Worker runs through runMetered, which is the only
// code that touches the `AI` binding (ai-usage.test.ts fails on a
// second one). A call that bypassed it would be spend no budget sees, and the
// per-account limits do not bound spend: accounts are free, and a limit per
// account multiplies by however many sign up.
//
// The `ai_usage` table (migration 0062) holds one row per unit of work: an
// Explore ask question, or one classifier call. A row is reserved before the
// model runs, at the most the work could spend, and settled after with what
// the replies reported. So work in flight counts at worst case, and so does a
// call that threw: the ledger can over-count and never under-counts. A
// reservation that cannot be written refuses the request.
//
// Two budgets, both checked before the reservation:
//
//   * The monthly budget, in USD over the UTC calendar month, summed over
//     every feature. One shared pool: whichever feature spends it, every
//     feature stops until the month turns.
//   * The classifier's daily ceiling, over the UTC calendar day, summed over
//     the classifier features only. Without it, one abuser retrying refused
//     uploads could spend the month's pool and switch every AI feature off
//     for the rest of the month. With it, they cost the classifier one day.
//
// The window is the calendar month and Cloudflare's invoice runs from the 5th,
// so one invoice can hold the end of one month's budget and the start of the
// next: at most twice the monthly budget.
//
// Tokens are priced at constants (FEATURE_PRICES). A Cloudflare price change
// makes the ledger wrong until the constant moves.
//
// Every statement runs on EVENTS_DB, the primary binding, for the reason
// countEventsSince does: a replica read misses what a concurrent request just
// committed, which under-counts (cloud/src/d1.ts).

import type { EventsEnv } from "./d1";
import { logError, setLogField } from "./log";
import { ASK_PRICES, type AskPrices } from "./query/ask";
import { ceilingFrom } from "./read-budget";
import { CLEF_PRICE_PER_M_INPUT, CLEF_VARIANT } from "./screenshots/clef";
import { errorResponse } from "./util";

export interface AiUsage {
	inputTokens: number;
	// The share of inputTokens the model's prompt cache served.
	cachedInputTokens: number;
	outputTokens: number;
}

// What a call that bills input only reserves and settles.
export function inputOnlyUsage(inputTokens: number): AiUsage {
	return { inputTokens, cachedInputTokens: 0, outputTokens: 0 };
}

// The `feature` column's values. Each is one call site.
export type AiFeature = "ask" | "screenshot" | "guide_image" | "guide_text";

// Clef bills input tokens only, and has no cached rate.
const CLEF_PRICES: AskPrices = {
	input: CLEF_PRICE_PER_M_INPUT[CLEF_VARIANT],
	cachedInput: CLEF_PRICE_PER_M_INPUT[CLEF_VARIANT],
	output: 0,
};

// USD per million tokens, by the model each feature calls.
const FEATURE_PRICES: Record<AiFeature, AskPrices> = {
	ask: ASK_PRICES,
	screenshot: CLEF_PRICES,
	guide_image: CLEF_PRICES,
	guide_text: CLEF_PRICES,
};

// The features the daily ceiling sums.
export const CLASSIFIER_FEATURES: readonly AiFeature[] = [
	"screenshot",
	"guide_image",
	"guide_text",
];

// What usage costs at its feature's prices, in USD.
export function costUsd(feature: AiFeature, usage: AiUsage): number {
	const prices = FEATURE_PRICES[feature];
	const uncached = usage.inputTokens - usage.cachedInputTokens;
	return (
		(uncached * prices.input +
			usage.cachedInputTokens * prices.cachedInput +
			usage.outputTokens * prices.output) /
		1e6
	);
}

// ---------- Budgets ----------

export interface AiLedgerEnv extends EventsEnv {
	// Workers AI. Read by runMetered and by nothing else.
	AI: Ai;
	// Optional: unset falls back to the constants below.
	AI_MONTHLY_BUDGET_USD?: string;
	CLASSIFIER_DAILY_BUDGET_CENTS?: string;
}

// The defaults only. The derivation is in cloud/wrangler.toml above the vars.
// The daily ceiling is in cents because ceilingFrom reads whole numbers and
// the ceiling is under a dollar.
export const AI_MONTHLY_BUDGET_USD = 10;
export const CLASSIFIER_DAILY_BUDGET_CENTS = 50;

function aiBudgets(env: AiLedgerEnv): {
	monthlyUsd: number;
	classifierDailyUsd: number;
} {
	return {
		monthlyUsd: ceilingFrom(
			env.AI_MONTHLY_BUDGET_USD,
			AI_MONTHLY_BUDGET_USD,
			"AI_MONTHLY_BUDGET_USD",
		),
		classifierDailyUsd:
			ceilingFrom(
				env.CLASSIFIER_DAILY_BUDGET_CENTS,
				CLASSIFIER_DAILY_BUDGET_CENTS,
				"CLASSIFIER_DAILY_BUDGET_CENTS",
			) / 100,
	};
}

// ---------- Reading the ledger ----------

export type UsageWindow = "month" | "day";

function usageSinceSql(start: "start of month" | "start of day"): string {
	return `SELECT
	feature,
	COUNT(*) AS units,
	COALESCE(SUM(input_tokens), 0) AS input_tokens,
	COALESCE(SUM(cached_input_tokens), 0) AS cached_input_tokens,
	COALESCE(SUM(output_tokens), 0) AS output_tokens
FROM ai_usage
WHERE created_at >= datetime('now', '${start}')
GROUP BY feature`;
}

// Usage per feature since the start of the current UTC month or day. SQL
// strings so `./per-ankh admin ask status` runs the same statements through
// wrangler that the budgets read.
export const USAGE_SINCE_SQL: Record<UsageWindow, string> = {
	month: usageSinceSql("start of month"),
	day: usageSinceSql("start of day"),
};

export interface UsageRow {
	feature: AiFeature;
	// Rows: questions for `ask`, calls for a classifier feature.
	units: number;
	input_tokens: number;
	cached_input_tokens: number;
	output_tokens: number;
}

// What the rows cost, in USD, over every feature or over `features`.
export function spendUsd(
	rows: readonly UsageRow[],
	features?: readonly AiFeature[],
): number {
	let total = 0;
	for (const row of rows) {
		if (features && !features.includes(row.feature)) continue;
		total += costUsd(row.feature, {
			inputTokens: row.input_tokens,
			cachedInputTokens: row.cached_input_tokens,
			outputTokens: row.output_tokens,
		});
	}
	return total;
}

async function usageSince(
	db: D1Database,
	window: UsageWindow,
): Promise<UsageRow[]> {
	const rows = await db.prepare(USAGE_SINCE_SQL[window]).all<UsageRow>();
	return rows.results;
}

// ---------- Running a call ----------

async function reserve(db: D1Database, charge: AiCharge): Promise<number> {
	const row = await db
		.prepare(
			`INSERT INTO ai_usage
			   (feature, user_id, ip_address,
			    input_tokens, cached_input_tokens, output_tokens)
			 VALUES (?, ?, ?, ?, ?, ?)
			 RETURNING id`,
		)
		.bind(
			charge.feature,
			charge.userId,
			charge.ip,
			charge.reserved.inputTokens,
			charge.reserved.cachedInputTokens,
			charge.reserved.outputTokens,
		)
		.first<{ id: number }>();
	if (!row) throw new Error("ai_usage insert returned no id");
	return row.id;
}

async function settle(
	db: D1Database,
	id: number,
	usage: AiUsage,
): Promise<void> {
	await db
		.prepare(
			`UPDATE ai_usage
			 SET input_tokens = ?, cached_input_tokens = ?, output_tokens = ?
			 WHERE id = ?`,
		)
		.bind(usage.inputTokens, usage.cachedInputTokens, usage.outputTokens, id)
		.run();
}

export interface AiCharge {
	feature: AiFeature;
	userId: string;
	// Stored only where a limit counts rows per IP, which is `ask`.
	ip: string | null;
	// The most the work can spend. What the row holds until it is settled.
	reserved: AiUsage;
}

// Why a call did not run. `ledger_unavailable` is a budget read or a
// reservation that failed: the request is refused, because a call without a
// row is spend the budgets never see.
export type AiRefusal =
	"monthly_budget" | "daily_budget" | "ledger_unavailable";

// Run model work against the budgets: check them, reserve, run, settle.
//
// `run` receives the binding and returns its result with the usage the replies
// reported. A `run` that throws leaves the reservation standing and the throw
// propagates: the call may still have been billed, and its usage is not known.
// Usage that reports no input tokens leaves the reservation standing too.
// Every call reads its prompt, so a zero means the reply carried no usage, not
// that the call was free. A settle that fails also leaves it standing, and the
// result is still returned.
//
// The budget reads and the reservation are separate statements, so requests
// that arrive together can each pass the check before any of them is counted.
// The overshoot is at most their reservations.
export async function runMetered<T>(
	env: AiLedgerEnv,
	charge: AiCharge,
	run: (ai: Ai) => Promise<{ value: T; usage: AiUsage }>,
): Promise<{ ok: true; value: T } | { ok: false; refusal: AiRefusal }> {
	const refuse = (refusal: AiRefusal): { ok: false; refusal: AiRefusal } => {
		setLogField("ai_refusal", refusal);
		return { ok: false, refusal };
	};
	const db = env.EVENTS_DB;
	let reservation: number;
	try {
		const budgets = aiBudgets(env);
		if (spendUsd(await usageSince(db, "month")) >= budgets.monthlyUsd) {
			return refuse("monthly_budget");
		}
		if (
			CLASSIFIER_FEATURES.includes(charge.feature) &&
			spendUsd(await usageSince(db, "day"), CLASSIFIER_FEATURES) >=
				budgets.classifierDailyUsd
		) {
			return refuse("daily_budget");
		}
		reservation = await reserve(db, charge);
	} catch (e) {
		logError("ai_usage_reserve_failed", e, { feature: charge.feature });
		return refuse("ledger_unavailable");
	}

	const { value, usage } = await run(env.AI);
	if (usage.inputTokens > 0) {
		try {
			await settle(db, reservation, usage);
		} catch (e) {
			logError("ai_usage_settle_failed", e, { feature: charge.feature });
		}
	}
	return { ok: true, value };
}

// What a classifier path answers when a budget refuses it. Its own codes, so
// a spent budget does not read as the classifier being down
// (CLASSIFIER_UNAVAILABLE). The upload and publish UIs show the message as
// written.
export function classifierBudgetResponse(
	refusal: Exclude<AiRefusal, "ledger_unavailable">,
	subject: "Screenshot" | "Guide",
	cors: Record<string, string>,
): Response {
	return refusal === "monthly_budget"
		? errorResponse(
				`${subject} screening is paused until next month`,
				429,
				cors,
				"RATE_LIMIT_AI_BUDGET",
			)
		: errorResponse(
				`${subject} screening is paused until tomorrow`,
				429,
				cors,
				"RATE_LIMIT_CLASSIFIER_DAILY",
			);
}
