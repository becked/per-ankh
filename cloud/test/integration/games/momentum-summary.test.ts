// The momentum summary's generation on GET /v1/games/:id (issue #406), against
// real D1 and KV with the model stubbed.
//
// env.AI is replaced in every test, as the ask and screenshot tests do it: the
// test isolate has no AI binding (vitest.config.mts). What is pinned here is
// what the Worker does around the model — who starts an attempt, the off
// switch, the AI budgets, the claim, the failure record, the restore on
// re-import — not what the model writes. The eval (scripts/eval-momentum-summary.ts) is
// where the model's text is measured.

import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
	MOMENTUM_SUMMARY_DISABLED_KEY,
	SUMMARY_MODEL,
	SUMMARY_PROMPT_VERSION,
	SUMMARY_TOOL_NAME,
} from "../../../src/momentum-summary/summary";
import { aiUsageRows, withAiSpend } from "../../helpers/ai-usage";
import { makeUser, type TestUser } from "../../helpers/builders";
import { pollUntil } from "../../helpers/poll";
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
// turning point with a sentence that passes the checks.
let answer: (call: ModelCall) => unknown;

// The turning points the user message lists.
const turningPoints = (call: ModelCall): number =>
	(call.inputs.messages[1].content.match(/^## Turning point \d+:/gm) ?? [])
		.length;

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
		points: Array.from({ length: turningPoints(call) }, (_, i) => ({
			leg: i + 1,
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

async function view(
	gameId: string,
	as: TestUser | null,
): Promise<{ momentum_summary?: unknown }> {
	const res = await request.get({
		path: `/v1/games/${gameId}`,
		as: as ?? undefined,
	});
	expect(res.status).toBe(200);
	return (await res.json()) as { momentum_summary?: unknown };
}

interface Row {
	status: string;
	attempts: number;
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
		const points = turningPoints(calls[0]);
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
			last_error: failed?.last_error,
		});
		expect(await aiUsageRows(viewer.userId)).toHaveLength(0);
	});

	it("records a refused takeover of a cancelled claim as that claim's cancellation", async () => {
		const gameId = await upload();
		await env.SHARE_DB.prepare(
			`INSERT INTO momentum_summaries
			   (game_id, status, attempts, parser_version, momentum_version,
			    prompt_version, model, updated_at)
			 VALUES (?, 'pending', 1, '2.4.0', 2, 1, 'm', '2020-01-01 00:00:00')`,
		)
			.bind(gameId)
			.run();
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

	it("records a reply that fails the checks, retries on the next view, and stops after two attempts", async () => {
		answer = () => toolReply({ headline: "Too few", points: [] });
		const gameId = await upload();

		await view(gameId, owner);
		await pollUntil(settled(gameId));
		const first = await row(gameId);
		expect(first).toMatchObject({ status: "failed", attempts: 1 });
		expect(first?.last_error).toMatch(/^0 points for \d+ turning points$/);
		expect(first?.headline).toBeNull();

		await view(gameId, viewer);
		await pollUntil(async () => (await row(gameId))?.attempts === 2);
		await pollUntil(settled(gameId));
		expect(await row(gameId)).toMatchObject({ status: "failed", attempts: 2 });
		// One ledger row per attempt, each charged to the view that started it.
		expect(await aiUsageRows(owner.userId)).toHaveLength(1);
		expect(await aiUsageRows(viewer.userId)).toHaveLength(1);

		await view(gameId, owner);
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
			last_error: "model_error: model down",
		});
		// The worst case: a token per byte of the request, and the output cap.
		const [charge] = await aiUsageRows(owner.userId);
		expect(charge.feature).toBe("momentum_summary");
		expect(charge.input_tokens).toBeGreaterThan(3000);
		expect(charge.output_tokens).toBe(2048);
	});

	it("makes one model call for two first views at once", async () => {
		const gameId = await upload();
		await Promise.all([view(gameId, owner), view(gameId, viewer)]);
		await pollUntil(settled(gameId));
		await idle();
		expect(calls).toHaveLength(1);
		expect(await row(gameId)).toMatchObject({ status: "done", attempts: 1 });
	});

	it("takes over a claim left pending past the waitUntil limit and records it as cancelled", async () => {
		const gameId = await upload();
		await env.SHARE_DB.prepare(
			`INSERT INTO momentum_summaries
			   (game_id, status, attempts, parser_version, momentum_version,
			    prompt_version, model, updated_at)
			 VALUES (?, 'pending', 1, '2.4.0', 2, 1, 'm', '2020-01-01 00:00:00')`,
		)
			.bind(gameId)
			.run();
		await view(gameId, owner);
		await pollUntil(settled(gameId));
		expect(await row(gameId)).toMatchObject({
			status: "done",
			attempts: 2,
			last_error: "cancelled",
		});
	});

	it("leaves a claim that is still running alone", async () => {
		const gameId = await upload();
		await env.SHARE_DB.prepare(
			`INSERT INTO momentum_summaries
			   (game_id, status, attempts, parser_version, momentum_version,
			    prompt_version, model)
			 VALUES (?, 'pending', 1, '2.4.0', 2, 1, 'm')`,
		)
			.bind(gameId)
			.run();
		await view(gameId, owner);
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
