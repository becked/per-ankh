// The momentum summary's generation on GET /v1/games/:id (issue #406), against
// real D1 and KV with the model stubbed.
//
// env.AI is replaced in every test, as the ask and screenshot tests do it: the
// test isolate has no AI binding (vitest.config.mts). What is pinned here is
// what the Worker does around the model — who starts an attempt, the off
// switch, the AI budgets, the claim, the failure record, the restore on
// re-import — not what the model writes. The eval (scripts/eval-momentum-summary.ts) is
// where the model's text is measured.

import { applyD1Migrations, env, SELF } from "cloudflare:test";
import { nanoid } from "nanoid";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
	MOMENTUM_SUMMARY_VIEW_PER_HOUR,
	momentumSummaryViewPerHour,
} from "../../../src/momentum-summary/handler";
import {
	summaryFailureCountSql,
	type SummaryFailureCountRow,
} from "../../../src/momentum-summary/store";
import {
	MOMENTUM_SUMMARY_DISABLED_KEY,
	SUMMARY_MODEL,
	SUMMARY_PROMPT_VERSION,
	SUMMARY_TOOL_NAME,
} from "../../../src/momentum-summary/summary";
import { aiUsageRows, withAiSpend } from "../../helpers/ai-usage";
import { expectErrorCode, expectOk } from "../../helpers/assertions";
import { makeUser, type TestUser } from "../../helpers/builders";
import { pollUntil } from "../../helpers/poll";
import { ipHeaders, seedEvents } from "../../helpers/rate-limit";
import { postMultipart, request } from "../../helpers/requests";
import { buildUploadFormData } from "../../helpers/save-blob";
import { withVar } from "../../helpers/vars";

interface ModelCall {
	model: string;
	inputs: { messages: { role: string; content: string }[] };
	options: { extraHeaders?: Record<string, string> } | undefined;
}

let calls: ModelCall[] = [];
// What the stubbed model does with a call. The default answers every
// stretch with a sentence that passes the checks.
let answer: (call: ModelCall) => unknown;

// The stretches the user message lists.
const stretches = (call: ModelCall): number =>
	(call.inputs.messages[1].content.match(/^## Stretch \d+:/gm) ?? []).length;

function toolReply(args: unknown): unknown {
	return {
		choices: [
			{
				message: {
					role: "assistant",
					content: null,
					tool_calls: [
						{
							id: "call_0",
							type: "function",
							function: {
								name: SUMMARY_TOOL_NAME,
								arguments: JSON.stringify(args),
							},
						},
					],
				},
			},
		],
		usage: {
			prompt_tokens: 3000,
			completion_tokens: 200,
			prompt_tokens_details: { cached_tokens: 1000 },
		},
	};
}

const passingReply = (call: ModelCall): unknown =>
	toolReply({
		headline: "The lead changed hands",
		points: Array.from({ length: stretches(call) }, (_, i) => ({
			stretch: i + 1,
			sentence: "The curve swung.",
		})),
	});

let owner: TestUser;
let viewer: TestUser;

beforeAll(async () => {
	await applyD1Migrations(env.SHARE_DB, env.TEST_MIGRATIONS);
	owner = await makeUser();
	viewer = await makeUser();
});

beforeEach(async () => {
	calls = [];
	answer = passingReply;
	(env as unknown as { AI: unknown }).AI = {
		run: async (
			model: string,
			inputs: ModelCall["inputs"],
			options: ModelCall["options"],
		) => {
			const call = { model, inputs, options };
			calls.push(call);
			return answer(call);
		},
	};
	await env.SESSIONS_KV.delete(MOMENTUM_SUMMARY_DISABLED_KEY);
	await env.SHARE_DB.prepare(`DELETE FROM momentum_summaries`).run();
	await env.SHARE_DB.prepare(`DELETE FROM ai_usage`).run();
});

// A duel whose lead swings back and forth: side 0 is 12 ahead on every stat
// for eight turns, then 12 behind for eight, over 40 turns.
function duelTurns(): { player: number; values: number[] }[] {
	return [
		{
			player: 0,
			values: Array.from({ length: 40 }, (_, i) =>
				Math.floor(i / 8) % 2 === 0 ? 32 : 8,
			),
		},
		{ player: 1, values: Array.from({ length: 40 }, () => 20) },
	];
}

async function upload(
	opts: { nonce?: string; parserVersion?: string; humans?: number } = {},
): Promise<string> {
	const res = await postMultipart({
		path: "/v1/games",
		form: await buildUploadFormData({
			winnerIndex: 0,
			turns: duelTurns(),
			...opts,
		}),
		as: owner,
	});
	expect(res.status, await res.clone().text()).toBeLessThan(300);
	const body = (await res.json()) as { game_id: string };
	await env.SHARE_DB.prepare(`UPDATE games SET is_public = 1 WHERE game_id = ?`)
		.bind(body.game_id)
		.run();
	return body.game_id;
}

interface GameView {
	momentum_summary?: unknown;
	momentum_summary_pending?: boolean;
}

async function view(gameId: string, as: TestUser | null): Promise<GameView> {
	const res = await request.get({
		path: `/v1/games/${gameId}`,
		as: as ?? undefined,
	});
	expect(res.status).toBe(200);
	return (await res.json()) as GameView;
}

// GET /v1/games/:id/momentum-summary, as the Overview tab polls it. Each call
// names its IP, so a test that spends the budget owns its bucket.
function summaryStatus(
	gameId: string,
	as: TestUser | null,
	ip = "203.0.113.120",
): Promise<Response> {
	const headers: Record<string, string> = ipHeaders(ip);
	if (as) headers["Cookie"] = `session=${as.sessionToken}`;
	return SELF.fetch(`http://test/v1/games/${gameId}/momentum-summary`, {
		headers,
	});
}

interface StatusBody {
	status: string;
	summary?: unknown;
}

// The status reads charged to one IP's budget.
async function statusReads(ip: string): Promise<number> {
	const row = await env.SHARE_DB.prepare(
		`SELECT COUNT(*) AS n FROM events
		 WHERE event_type = 'momentum_summary_view' AND ip_address = ?`,
	)
		.bind(ip)
		.first<{ n: number }>();
	return row?.n ?? 0;
}

interface Row {
	status: string;
	attempts: number;
	check_failures: number;
	retry_after: string;
	last_error: string | null;
	headline: string | null;
	points: string | null;
	model: string;
	prompt_version: number;
	created_at: string;
	updated_at: string;
}

const row = (gameId: string): Promise<Row | null> =>
	env.SHARE_DB.prepare(`SELECT * FROM momentum_summaries WHERE game_id = ?`)
		.bind(gameId)
		.first<Row>();

const settled = (gameId: string) => async (): Promise<boolean> => {
	const r = await row(gameId);
	return r != null && r.status !== "pending";
};

// For a row that is already 'failed' before the view, where settled() would
// not wait.
const done = (gameId: string) => async (): Promise<boolean> =>
	(await row(gameId))?.status === "done";

const PAST = "2020-01-01 00:00:00";
const FUTURE = "2999-01-01 00:00:00";

// A row as an earlier attempt would have left it. The prompt version and the
// model default to the current ones, and updated_at to now.
async function seedRow(
	gameId: string,
	r: {
		status: "pending" | "failed" | "done";
		attempts: number;
		checkFailures?: number;
		retryAfter: string;
		updatedAt?: string;
		promptVersion?: number;
		model?: string;
	},
): Promise<void> {
	await env.SHARE_DB.prepare(
		`INSERT INTO momentum_summaries
		   (game_id, status, attempts, check_failures, retry_after,
		    parser_version, momentum_version, prompt_version, model, updated_at)
		 VALUES (?, ?, ?, ?, ?, '2.4.0', 2, ?, ?, COALESCE(?, datetime('now')))`,
	)
		.bind(
			gameId,
			r.status,
			r.attempts,
			r.checkFailures ?? 0,
			r.retryAfter,
			r.promptVersion ?? SUMMARY_PROMPT_VERSION,
			r.model ?? SUMMARY_MODEL,
			r.updatedAt ?? null,
		)
		.run();
}

// For the paths that must do nothing: there is no write to wait for, so this
// waits out what an attempt would take.
const idle = (): Promise<void> => pollUntil(() => false);

describe("GET /v1/games/:id — momentum summary", () => {
	it("writes the summary after a signed-in view and serves it on the next one", async () => {
		const gameId = await upload();
		const first = await view(gameId, owner);
		expect(first.momentum_summary).toBeUndefined();

		await pollUntil(settled(gameId));
		expect(calls).toHaveLength(1);
		expect(calls[0].model).toBe(SUMMARY_MODEL);
		expect(calls[0].options?.extraHeaders).toEqual({
			"x-session-affinity": "momentum-summary",
		});
		const points = stretches(calls[0]);
		expect(points).toBeGreaterThan(0);

		const stored = await row(gameId);
		expect(stored).toMatchObject({
			status: "done",
			attempts: 1,
			last_error: null,
			model: SUMMARY_MODEL,
			prompt_version: SUMMARY_PROMPT_VERSION,
		});
		// Charged to the viewer whose view started it: the reservation,
		// replaced with what the reply reported. No IP address.
		expect(await aiUsageRows(owner.userId)).toEqual([
			{
				feature: "momentum_summary",
				ip_address: null,
				input_tokens: 3000,
				cached_input_tokens: 1000,
				output_tokens: 200,
			},
		]);

		const second = (await view(gameId, viewer)) as {
			momentum_summary: {
				headline: string;
				points: { start_turn: number; end_turn: number; sentence: string }[];
			};
		};
		expect(second.momentum_summary.headline).toBe("The lead changed hands");
		expect(second.momentum_summary.points).toHaveLength(points);
		for (const p of second.momentum_summary.points) {
			expect(p.sentence).toBe("The curve swung.");
			expect(p.end_turn).toBeGreaterThan(p.start_turn);
		}
		// Served to a signed-out viewer too, and never generated again.
		const anon = await view(gameId, null);
		expect(anon.momentum_summary).toEqual(second.momentum_summary);
		await idle();
		expect(calls).toHaveLength(1);
	});

	it("flags a view that may start an attempt, and no view once the summary is stored", async () => {
		const gameId = await upload();
		expect((await view(gameId, owner)).momentum_summary_pending).toBe(true);
		await pollUntil(settled(gameId));
		const after = await view(gameId, viewer);
		expect(after.momentum_summary).toBeDefined();
		expect(after.momentum_summary_pending).toBeUndefined();
	});

	it("flags nothing on a signed-out view or for a game that is not two humans", async () => {
		const duel = await upload();
		expect((await view(duel, null)).momentum_summary_pending).toBeUndefined();
		const ffa = await upload({ humans: 3 });
		expect((await view(ffa, owner)).momentum_summary_pending).toBeUndefined();
	});

	it("starts nothing on a signed-out view", async () => {
		const gameId = await upload();
		await view(gameId, null);
		await idle();
		expect(calls).toHaveLength(0);
		expect(await row(gameId)).toBeNull();
	});

	it("starts nothing for a game that is not two humans", async () => {
		const gameId = await upload({ humans: 3 });
		await view(gameId, owner);
		await idle();
		expect(calls).toHaveLength(0);
		expect(await row(gameId)).toBeNull();
	});

	it("starts nothing while switched off, and still serves a stored summary", async () => {
		const gameId = await upload();
		await env.SESSIONS_KV.put(MOMENTUM_SUMMARY_DISABLED_KEY, "test");
		await view(gameId, owner);
		await idle();
		expect(calls).toHaveLength(0);
		expect(await row(gameId)).toBeNull();

		await env.SESSIONS_KV.delete(MOMENTUM_SUMMARY_DISABLED_KEY);
		await view(gameId, owner);
		await pollUntil(settled(gameId));
		await env.SESSIONS_KV.put(MOMENTUM_SUMMARY_DISABLED_KEY, "test");
		expect((await view(gameId, viewer)).momentum_summary).toBeDefined();
	});

	it("records nothing once the month's AI budget is spent", async () => {
		const gameId = await upload();
		// One pool for every feature. 4M ask input tokens at $0.30/M: $1.20
		// against a $1 budget.
		await withAiSpend("ask", "start of month", 4_000_000, async () => {
			await withVar("AI_MONTHLY_BUDGET_USD", "1", async () => {
				await view(gameId, owner);
				await idle();
			});
		});
		expect(calls).toHaveLength(0);
		expect(await row(gameId)).toBeNull();
		expect(await aiUsageRows(owner.userId)).toHaveLength(0);
	});

	it("records nothing once its daily ceiling is spent, and tries again on a later view", async () => {
		const gameId = await upload();
		// 4M input tokens at $0.30/M: $1.20 against the 50-cent default.
		await withAiSpend(
			"momentum_summary",
			"start of day",
			4_000_000,
			async () => {
				await view(gameId, owner);
				await idle();
			},
		);
		expect(calls).toHaveLength(0);
		expect(await row(gameId)).toBeNull();
		expect(await aiUsageRows(owner.userId)).toHaveLength(0);

		await view(gameId, owner);
		await pollUntil(settled(gameId));
		expect(await row(gameId)).toMatchObject({ status: "done", attempts: 1 });
	});

	it("gives a refused second attempt back to the failed attempt before it", async () => {
		answer = () => toolReply({ headline: "Too few", points: [] });
		const gameId = await upload();
		await view(gameId, owner);
		await pollUntil(settled(gameId));
		const failed = await row(gameId);
		expect(failed).toMatchObject({ status: "failed", attempts: 1 });

		await withAiSpend(
			"momentum_summary",
			"start of day",
			4_000_000,
			async () => {
				await view(gameId, viewer);
				await idle();
			},
		);
		expect(calls).toHaveLength(1);
		expect(await row(gameId)).toMatchObject({
			status: "failed",
			attempts: 1,
			check_failures: 1,
			last_error: failed?.last_error,
		});
		expect(await aiUsageRows(viewer.userId)).toHaveLength(0);
	});

	it("records a refused takeover of a cancelled claim as that claim's cancellation", async () => {
		const gameId = await upload();
		await seedRow(gameId, {
			status: "pending",
			attempts: 1,
			retryAfter: PAST,
			updatedAt: PAST,
		});
		await withAiSpend(
			"momentum_summary",
			"start of day",
			4_000_000,
			async () => {
				await view(gameId, owner);
				await idle();
			},
		);
		expect(calls).toHaveLength(0);
		expect(await row(gameId)).toMatchObject({
			status: "failed",
			attempts: 1,
			last_error: "cancelled",
		});
	});

	it("records a reply that fails the checks, retries on the next view, and stops after two failed checks", async () => {
		answer = () => toolReply({ headline: "Too few", points: [] });
		const gameId = await upload();

		await view(gameId, owner);
		await pollUntil(settled(gameId));
		const first = await row(gameId);
		expect(first).toMatchObject({
			status: "failed",
			attempts: 1,
			check_failures: 1,
		});
		expect(first?.last_error).toMatch(/^0 points for \d+ stretches$/);
		expect(first?.headline).toBeNull();

		await view(gameId, viewer);
		await pollUntil(async () => (await row(gameId))?.attempts === 2);
		await pollUntil(settled(gameId));
		expect(await row(gameId)).toMatchObject({
			status: "failed",
			attempts: 2,
			check_failures: 2,
		});
		// One ledger row per attempt, each charged to the view that started it.
		expect(await aiUsageRows(owner.userId)).toHaveLength(1);
		expect(await aiUsageRows(viewer.userId)).toHaveLength(1);

		// Out of failed checks, so the view says none may be running.
		expect(
			(await view(gameId, owner)).momentum_summary_pending,
		).toBeUndefined();
		await idle();
		expect(calls).toHaveLength(2);
	});

	it("records a model error, and keeps its reservation in the ledger", async () => {
		answer = () => {
			throw new Error("model down");
		};
		const gameId = await upload();
		await view(gameId, owner);
		await pollUntil(settled(gameId));
		const r = await row(gameId);
		expect(r).toMatchObject({
			status: "failed",
			attempts: 1,
			check_failures: 0,
			last_error: "model_error: model down",
		});
		// The worst case: a token per byte of the request, and the output cap.
		const [charge] = await aiUsageRows(owner.userId);
		expect(charge.feature).toBe("momentum_summary");
		expect(charge.input_tokens).toBeGreaterThan(3000);
		expect(charge.output_tokens).toBe(2048);
	});

	it("does not count a model error, and waits an hour before retrying it", async () => {
		answer = () => {
			throw new Error("model down");
		};
		const gameId = await upload();
		await view(gameId, owner);
		await pollUntil(settled(gameId));
		const due = await env.SHARE_DB.prepare(
			`SELECT retry_after > datetime('now', '+59 minutes') AS later
			 FROM momentum_summaries WHERE game_id = ?`,
		)
			.bind(gameId)
			.first<{ later: number }>();
		expect(due?.later).toBe(1);

		// Within the hour: no flag and no call. The owner's views, because the
		// owner's response is never cached.
		expect(
			(await view(gameId, owner)).momentum_summary_pending,
		).toBeUndefined();
		await idle();
		expect(calls).toHaveLength(1);

		// Past it: the next view retries, and the error was never counted.
		answer = passingReply;
		await env.SHARE_DB.prepare(
			`UPDATE momentum_summaries SET retry_after = ? WHERE game_id = ?`,
		)
			.bind(PAST, gameId)
			.run();
		expect((await view(gameId, owner)).momentum_summary_pending).toBe(true);
		await pollUntil(done(gameId));
		expect(calls).toHaveLength(2);
		expect(await row(gameId)).toMatchObject({
			status: "done",
			attempts: 2,
			check_failures: 0,
		});
	});

	it("tries a game out of failed checks again under a new prompt version or model", async () => {
		const oldPrompt = await upload();
		await seedRow(oldPrompt, {
			status: "failed",
			attempts: 2,
			checkFailures: 2,
			// Ignored under a new prompt version or model.
			retryAfter: FUTURE,
			promptVersion: SUMMARY_PROMPT_VERSION - 1,
		});
		const oldModel = await upload();
		await seedRow(oldModel, {
			status: "failed",
			attempts: 2,
			checkFailures: 2,
			retryAfter: FUTURE,
			model: "an-older-model",
		});

		for (const gameId of [oldPrompt, oldModel]) {
			expect((await view(gameId, owner)).momentum_summary_pending).toBe(true);
			await pollUntil(done(gameId));
			expect(await row(gameId)).toMatchObject({
				status: "done",
				attempts: 3,
				check_failures: 0,
				prompt_version: SUMMARY_PROMPT_VERSION,
				model: SUMMARY_MODEL,
			});
		}
		expect(calls).toHaveLength(2);
	});

	it("makes one model call for two first views at once", async () => {
		const gameId = await upload();
		await Promise.all([view(gameId, owner), view(gameId, viewer)]);
		await pollUntil(settled(gameId));
		await idle();
		expect(calls).toHaveLength(1);
		expect(await row(gameId)).toMatchObject({ status: "done", attempts: 1 });
	});

	it("takes over a cancelled claim once its hour has passed and records it as cancelled", async () => {
		const gameId = await upload();
		await seedRow(gameId, {
			status: "pending",
			attempts: 1,
			retryAfter: PAST,
			updatedAt: PAST,
		});
		await view(gameId, owner);
		await pollUntil(settled(gameId));
		expect(await row(gameId)).toMatchObject({
			status: "done",
			attempts: 2,
			last_error: "cancelled",
		});
	});

	it("waits out the hour before taking over a cancelled claim", async () => {
		const gameId = await upload();
		await seedRow(gameId, {
			status: "pending",
			attempts: 1,
			retryAfter: FUTURE,
			updatedAt: PAST,
		});
		expect(
			(await view(gameId, owner)).momentum_summary_pending,
		).toBeUndefined();
		await idle();
		expect(calls).toHaveLength(0);
		expect(await row(gameId)).toMatchObject({ status: "pending", attempts: 1 });
	});

	it("leaves a claim that is still running alone, under an older prompt version too, and flags the view", async () => {
		const gameId = await upload();
		await seedRow(gameId, {
			status: "pending",
			attempts: 1,
			retryAfter: FUTURE,
			promptVersion: SUMMARY_PROMPT_VERSION - 1,
		});
		// Flagged, so the view waits for the running attempt's result.
		expect((await view(gameId, owner)).momentum_summary_pending).toBe(true);
		await idle();
		expect(calls).toHaveLength(0);
		expect(await row(gameId)).toMatchObject({ status: "pending", attempts: 1 });
	});

	it("keeps a stored summary across a re-import of the save", async () => {
		const nonce = crypto.randomUUID();
		const gameId = await upload({ nonce });
		await view(gameId, owner);
		await pollUntil(settled(gameId));
		const before = await row(gameId);

		const again = await upload({ nonce, parserVersion: "2.4.1" });
		expect(again).toBe(gameId);
		expect(await row(gameId)).toEqual(before);
		expect((await view(gameId, viewer)).momentum_summary).toBeDefined();
		await idle();
		expect(calls).toHaveLength(1);
	});

	it("deletes the summary with its game", async () => {
		const gameId = await upload();
		await view(gameId, owner);
		await pollUntil(settled(gameId));
		const res = await request.delete({
			path: `/v1/games/${gameId}`,
			as: owner,
		});
		expect(res.status).toBeLessThan(300);
		expect(await row(gameId)).toBeNull();
	});
});

describe("admin momentum-summary status: the failed games", () => {
	it("splits the failed games by whether a later view tries them again", async () => {
		const countRow = async (): Promise<SummaryFailureCountRow | null> =>
			env.SHARE_DB.prepare(
				summaryFailureCountSql(
					SUMMARY_PROMPT_VERSION,
					`'${SUMMARY_MODEL.replaceAll("'", "''")}'`,
				),
			).first<SummaryFailureCountRow>();
		expect(await countRow()).toEqual({ will_retry: 0, out_of_tries: 0 });

		// Out of tries.
		await seedRow(await upload(), {
			status: "failed",
			attempts: 2,
			checkFailures: 2,
			retryAfter: PAST,
		});
		// Tried again: under an older prompt version, below the limit, and
		// a cancelled claim.
		await seedRow(await upload(), {
			status: "failed",
			attempts: 2,
			checkFailures: 2,
			retryAfter: PAST,
			promptVersion: SUMMARY_PROMPT_VERSION - 1,
		});
		await seedRow(await upload(), {
			status: "failed",
			attempts: 1,
			checkFailures: 1,
			retryAfter: PAST,
		});
		await seedRow(await upload(), {
			status: "pending",
			attempts: 1,
			retryAfter: FUTURE,
			updatedAt: PAST,
		});
		// Not failed: running, and done.
		await seedRow(await upload(), {
			status: "pending",
			attempts: 1,
			retryAfter: FUTURE,
		});
		await seedRow(await upload(), {
			status: "done",
			attempts: 1,
			retryAfter: FUTURE,
		});
		expect(await countRow()).toEqual({ will_retry: 3, out_of_tries: 1 });
	});
});

describe("GET /v1/games/:id/momentum-summary", () => {
	it("refuses a signed-out caller before spending the budget", async () => {
		const ip = "203.0.113.121";
		const gameId = await upload();
		await expectErrorCode(await summaryStatus(gameId, null, ip), {
			status: 401,
			code: "UNAUTHORIZED",
		});
		expect(await statusReads(ip)).toBe(0);
	});

	it("answers none before an attempt, then the summary the game read serves", async () => {
		const gameId = await upload();
		expect(
			await expectOk<StatusBody>(await summaryStatus(gameId, owner)),
		).toEqual({ status: "none" });

		await view(gameId, owner);
		await pollUntil(settled(gameId));
		const body = await expectOk<StatusBody>(
			await summaryStatus(gameId, viewer),
		);
		expect(body.status).toBe("done");
		expect(body.summary).toEqual((await view(gameId, viewer)).momentum_summary);
	});

	it("answers a failed attempt with no summary", async () => {
		answer = () => toolReply({ headline: "Too few", points: [] });
		const gameId = await upload();
		await view(gameId, owner);
		await pollUntil(settled(gameId));
		expect(
			await expectOk<StatusBody>(await summaryStatus(gameId, owner)),
		).toEqual({ status: "failed" });
	});

	it("starts no attempt", async () => {
		const gameId = await upload();
		await expectOk(await summaryStatus(gameId, owner));
		await idle();
		expect(calls).toHaveLength(0);
		expect(await row(gameId)).toBeNull();
	});

	it("serves a private game to its owner only", async () => {
		const gameId = await upload();
		await env.SHARE_DB.prepare(
			`UPDATE games SET is_public = 0 WHERE game_id = ?`,
		)
			.bind(gameId)
			.run();
		await expectOk(await summaryStatus(gameId, owner));
		await expectErrorCode(await summaryStatus(gameId, viewer), {
			status: 403,
			code: "FORBIDDEN",
		});
	});

	it("404s an unknown game", async () => {
		await expectErrorCode(await summaryStatus(nanoid(21), owner), {
			status: 404,
			code: "NOT_FOUND",
		});
	});

	it("records one momentum_summary_view per read, and 429s once the budget is spent", async () => {
		const gameId = await upload();
		const ip = "203.0.113.122";
		await expectOk(await summaryStatus(gameId, owner, ip));
		// The audit insert is fire-and-forget.
		await pollUntil(async () => (await statusReads(ip)) >= 1);
		expect(await statusReads(ip)).toBe(1);

		const full = "203.0.113.123";
		await seedEvents(
			"momentum_summary_view",
			full,
			MOMENTUM_SUMMARY_VIEW_PER_HOUR,
		);
		await expectErrorCode(await summaryStatus(gameId, owner, full), {
			status: 429,
			code: "RATE_LIMIT_MOMENTUM_SUMMARY",
		});
	});

	it("the configured var is the constant", () => {
		// Pins that wrangler.toml carries the var: a test that only exercised
		// the fallback would pass with no var at all.
		expect(env.MOMENTUM_SUMMARY_VIEW_PER_HOUR).toBe(
			String(MOMENTUM_SUMMARY_VIEW_PER_HOUR),
		);
		expect(momentumSummaryViewPerHour(env)).toBe(
			MOMENTUM_SUMMARY_VIEW_PER_HOUR,
		);
	});
});
