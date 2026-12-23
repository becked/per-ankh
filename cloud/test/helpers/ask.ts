// The Explore ask's model stub and shared state, for the tests of the routes
// that take a question.

import { env } from "cloudflare:test";
import { ASK_DISABLED_KEY, ASK_TOOL_NAME } from "../../src/query/ask";
import { ASK_CACHE_KEY_ROOT } from "../../src/query/ask-cache";

// A chat-completions reply carrying one call of the answer tool.
export function toolReply(args: Record<string, unknown>): unknown {
	return {
		id: "chatcmpl-test",
		object: "chat.completion",
		created: 0,
		model: "stub",
		choices: [
			{
				index: 0,
				finish_reason: "tool_calls",
				message: {
					role: "assistant",
					content: null,
					tool_calls: [
						{
							id: "call_0",
							type: "function",
							function: {
								name: ASK_TOOL_NAME,
								arguments: JSON.stringify(args),
							},
						},
					],
				},
			},
		],
		usage: { prompt_tokens: 9000, completion_tokens: 120, total_tokens: 9120 },
	};
}

// Clears what one question leaves for the next: the off switch, the answer
// cache and the ledger. A file's tests ask the same questions, and each
// expects the model to answer.
export async function resetAskState(): Promise<void> {
	await env.SESSIONS_KV.delete(ASK_DISABLED_KEY);
	const cached = await env.SESSIONS_KV.list({ prefix: ASK_CACHE_KEY_ROOT });
	for (const k of cached.keys) await env.SESSIONS_KV.delete(k.name);
	await env.SHARE_DB.prepare(`DELETE FROM ai_usage`).run();
}
