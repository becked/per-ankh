// One attempt at a game's momentum summary (issue #406), run by GET
// /v1/games/:id on ctx.waitUntil after the response is built, so the view that
// starts it is not delayed. That response cannot carry the result, so game
// detail's momentum chart (GameMomentum.svelte) polls
// GET /v1/games/:id/momentum-summary (handler.ts) for it.
//
// Cheapest refusal first, and none of them records anything:
//
//   1. The game: only a game the Overview tab draws a curve for gets a
//      summary (summaryInputFromBlob). Built from the blob the handler already
//      decompressed, so an attempt makes no second R2 read.
//   2. The off switch, a SESSIONS_KV key. A read that throws counts as off.
//   3. The claim (store.ts), which also enforces the retry rules and keeps
//      two first views at once to one call.
//   4. The AI ledger (runMetered, cloud/src/ai-usage.ts): the shared monthly
//      budget and the summary's own daily ceiling. A refusal gives the claim
//      back (releaseSummaryClaim), so it is not counted as an attempt and a
//      later signed-in view can try again.
//
// Then one model call, bounded by SUMMARY_CALL_DEADLINE_MS so the failure can
// still be written inside the waitUntil limit, the checks, and the write. A
// model error, a call past the deadline or a reply that fails the checks
// stores no text and records the reason. Only a failed check counts toward
// the limit; a failed call waits an hour instead (SummaryFailure, store.ts).
// A cancellation that lands before the write leaves the claim pending, and
// the next claim records it as cancelled.
//
// The ledger is checked after the claim rather than before, because
// runMetered reserves the call's spend as it checks: a reservation for a view
// that then lost the claim would charge for a call nobody made.

import {
	runMetered,
	type AiLedgerEnv,
	type AiUsage,
	type MeteredResult,
} from "../ai-usage";
import { MOMENTUM_MODEL_VERSION } from "../generated/momentum";
import { logError, logEvent } from "../log";
import {
	claimSummary,
	releaseSummaryClaim,
	settleSummaryDone,
	settleSummaryFailed,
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

export interface MomentumSummaryEnv extends AiLedgerEnv {
	SESSIONS_KV: KVNamespace;
}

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
	// The signed-in viewer whose view starts the attempt. The ledger charges
	// the attempt to them.
	userId: string,
): Promise<void> {
	try {
		await attempt(env, game, userId);
	} catch (e) {
		logError("momentum_summary_failed", e, { game_id: game.gameId });
	}
}

async function attempt(
	env: MomentumSummaryEnv,
	game: SummaryGame,
	userId: string,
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

	const attemptNo = await claimSummary(env.EVENTS_DB, {
		gameId: game.gameId,
		parserVersion: game.parserVersion,
		momentumVersion: MOMENTUM_MODEL_VERSION,
		promptVersion: SUMMARY_PROMPT_VERSION,
		model: SUMMARY_MODEL,
	});
	if (attemptNo == null) return;

	const reserved = reservedUsage(
		buildSummaryInputs(input, SUMMARY_REASONING_EFFORT),
	);
	let metered: MeteredResult<{ outcome: SummaryOutcome; usage: AiUsage }>;
	const started = Date.now();
	try {
		metered = await runMetered(
			env,
			{
				feature: "momentum_summary",
				userId,
				ip: null,
				source: null,
				reserved,
			},
			async (ai) => {
				const outcome = await withDeadline(
					writeSummary(input, {
						callModel: (modelInputs) =>
							ai.run(SUMMARY_MODEL, modelInputs, {
								extraHeaders: {
									"x-session-affinity": SUMMARY_SESSION_AFFINITY,
								},
							}),
					}),
					SUMMARY_CALL_DEADLINE_MS,
				);
				const usage = settledUsage(outcome.usage, reserved);
				return { value: { outcome, usage }, usage };
			},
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
			reason,
			"call",
		);
		return;
	}
	if (!metered.ok) {
		logEvent("info", "momentum_summary_refused", {
			game_id: game.gameId,
			refusal: metered.refusal,
		});
		await releaseSummaryClaim(env.EVENTS_DB, game.gameId, attemptNo);
		return;
	}

	const { outcome, usage } = metered.value;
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
			outcome.summary,
		);
	} else {
		await settleSummaryFailed(
			env.EVENTS_DB,
			game.gameId,
			attemptNo,
			outcome.message,
			"check",
		);
	}
}
