// One attempt at a game's momentum summary (issue #406), run by GET
// /v1/games/:id on ctx.waitUntil after the response is built, so the view that
// starts it is not delayed and does not show the result.
//
// Cheapest refusal first, and every one before the claim records nothing:
//
//   1. The game: only a game the Overview tab draws a curve for gets a
//      summary (summaryInputFromBlob). Built from the blob the handler already
//      decompressed, so an attempt makes no second R2 read.
//   2. The off switch, a SESSIONS_KV key. A read that throws counts as off.
//   3. The monthly budget. At the cap, a game without a summary stays without
//      one and no attempt is recorded.
//   4. The claim (store.ts), which also enforces the attempt limit and keeps
//      two first views at once to one call.
//
// Then one model call, bounded by SUMMARY_CALL_DEADLINE_MS so the failure can
// still be written inside the waitUntil limit, the checks, and the write. A
// model error, a call past the deadline or a reply that fails the checks
// stores no text and records the reason. A cancellation that lands before the
// write leaves the claim pending, and the next claim records it as cancelled.

import type { EventsEnv } from "../d1";
import { MOMENTUM_MODEL_VERSION } from "../generated/momentum";
import { logError, logEvent } from "../log";
import { ceilingFrom } from "../read-budget";
import {
	claimSummary,
	settleSummaryDone,
	settleSummaryFailed,
	summaryMonthToDateCostUsd,
} from "./store";
import {
	buildSummaryInputs,
	MOMENTUM_SUMMARY_DISABLED_KEY,
	reservedUsage,
	settledUsage,
	SUMMARY_CALL_DEADLINE_MS,
	SUMMARY_MODEL,
	SUMMARY_PROMPT_VERSION,
	SUMMARY_REASONING_EFFORT,
	SUMMARY_SESSION_AFFINITY,
	summaryInputFromBlob,
	writeSummary,
	type SummaryBlob,
	type SummaryOutcome,
} from "./summary";

export interface MomentumSummaryEnv extends EventsEnv {
	// Workers AI, for the model call that writes the summary.
	AI: Ai;
	SESSIONS_KV: KVNamespace;
	// The monthly budget in whole USD, its own and not a share of the Explore
	// ask's ASK_MONTHLY_BUDGET_USD. Optional: unset falls back to the constant
	// below.
	MOMENTUM_SUMMARY_MONTHLY_BUDGET_USD?: string;
}

// The default only; cloud/wrangler.toml sets the var. PLACEHOLDER(#406 eval):
// the figure comes from the eval's cost per game.
export const MOMENTUM_SUMMARY_MONTHLY_BUDGET_USD = 1;

class DeadlineError extends Error {
	constructor() {
		super(`no reply within ${SUMMARY_CALL_DEADLINE_MS} ms`);
		this.name = "DeadlineError";
	}
}

function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | null = null;
	const deadline = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new DeadlineError()), ms);
	});
	return Promise.race([work, deadline]).finally(() => {
		if (timer != null) clearTimeout(timer);
	});
}

export interface SummaryGame {
	gameId: string;
	parserVersion: string;
	/** The decompressed blob, as parsed. */
	blob: unknown;
}

/**
 * One attempt. Never throws: it runs after the response has gone, so every
 * failure is logged here.
 */
export async function generateMomentumSummary(
	env: MomentumSummaryEnv,
	game: SummaryGame,
): Promise<void> {
	try {
		await attempt(env, game);
	} catch (e) {
		logError("momentum_summary_failed", e, { game_id: game.gameId });
	}
}

async function attempt(
	env: MomentumSummaryEnv,
	game: SummaryGame,
): Promise<void> {
	const input = summaryInputFromBlob(game.blob as SummaryBlob);
	if (!input) return;

	let switchedOff: boolean;
	try {
		switchedOff =
			(await env.SESSIONS_KV.get(MOMENTUM_SUMMARY_DISABLED_KEY)) !== null;
	} catch (e) {
		logError("momentum_summary_switch_read_failed", e, {
			game_id: game.gameId,
		});
		return;
	}
	if (switchedOff) return;

	const budget = ceilingFrom(
		env.MOMENTUM_SUMMARY_MONTHLY_BUDGET_USD,
		MOMENTUM_SUMMARY_MONTHLY_BUDGET_USD,
		"MOMENTUM_SUMMARY_MONTHLY_BUDGET_USD",
	);
	if ((await summaryMonthToDateCostUsd(env.EVENTS_DB)) >= budget) {
		logEvent("info", "momentum_summary_budget_spent", {
			game_id: game.gameId,
		});
		return;
	}

	const inputs = buildSummaryInputs(input, SUMMARY_REASONING_EFFORT);
	const reserved = reservedUsage(inputs);
	const attemptNo = await claimSummary(env.EVENTS_DB, {
		gameId: game.gameId,
		parserVersion: game.parserVersion,
		momentumVersion: MOMENTUM_MODEL_VERSION,
		promptVersion: SUMMARY_PROMPT_VERSION,
		model: SUMMARY_MODEL,
		reserved,
	});
	if (attemptNo == null) return;

	let outcome: SummaryOutcome;
	const started = Date.now();
	try {
		outcome = await withDeadline(
			writeSummary(input, {
				callModel: (modelInputs) =>
					env.AI.run(SUMMARY_MODEL, modelInputs, {
						extraHeaders: {
							"x-session-affinity": SUMMARY_SESSION_AFFINITY,
						},
					}),
			}),
			SUMMARY_CALL_DEADLINE_MS,
		);
	} catch (e) {
		// The reservation stands: a call that threw or ran past the deadline
		// may still have been billed, and its usage is not known.
		const reason =
			e instanceof DeadlineError
				? "timeout"
				: `model_error: ${e instanceof Error ? e.message : String(e)}`;
		logEvent("warn", "momentum_summary_attempt", {
			game_id: game.gameId,
			attempt: attemptNo,
			outcome: "failed",
			reason,
			ms: Date.now() - started,
		});
		await settleSummaryFailed(
			env.EVENTS_DB,
			game.gameId,
			attemptNo,
			reserved,
			reserved,
			reason,
		);
		return;
	}

	const usage = settledUsage(outcome.usage, reserved);
	logEvent(
		outcome.kind === "done" ? "info" : "warn",
		"momentum_summary_attempt",
		{
			game_id: game.gameId,
			attempt: attemptNo,
			outcome: outcome.kind,
			...(outcome.kind === "failed" ? { reason: outcome.message } : {}),
			ms: Date.now() - started,
			input_tokens: usage.inputTokens,
			cached_input_tokens: usage.cachedInputTokens,
			output_tokens: usage.outputTokens,
		},
	);
	if (outcome.kind === "done") {
		await settleSummaryDone(
			env.EVENTS_DB,
			game.gameId,
			attemptNo,
			reserved,
			usage,
			outcome.summary,
		);
	} else {
		await settleSummaryFailed(
			env.EVENTS_DB,
			game.gameId,
			attemptNo,
			reserved,
			usage,
			outcome.message,
		);
	}
}
