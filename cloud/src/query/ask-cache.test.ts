import { describe, expect, it } from "vitest";

import type { AskOutcome } from "./ask";
import { askCacheKey, writeCachedAnswer } from "./ask-cache";

describe("askCacheKey", () => {
	it("folds case and runs of whitespace in the question", async () => {
		expect(await askCacheKey("Who built the Pyramids?", "2026-11-17")).toBe(
			await askCacheKey("  who built   the PYRAMIDS? ", "2026-11-17"),
		);
	});

	it("is a new key on a new date", async () => {
		expect(await askCacheKey("Who built the Pyramids?", "2026-11-17")).not.toBe(
			await askCacheKey("Who built the Pyramids?", "2026-11-18"),
		);
	});

	it("is a new key for a different question", async () => {
		expect(await askCacheKey("Who built the Pyramids?", "2026-11-17")).not.toBe(
			await askCacheKey("Who built the Colossus?", "2026-11-17"),
		);
	});

	it("keeps the question text out of the key", async () => {
		const key = await askCacheKey(
			"How many games has Alice played?",
			"2026-11-17",
		);
		expect(key).toMatch(/^query_ask:answer:v\d+:[0-9a-f]{64}$/);
	});
});

describe("writeCachedAnswer", () => {
	async function keysWritten(rosterFailed: boolean): Promise<string[]> {
		const keys: string[] = [];
		const kv = {
			put: async (key: string) => {
				keys.push(key);
			},
		} as unknown as KVNamespace;
		const outcome: AskOutcome = {
			kind: "unsupported",
			reason: "No religions.",
			suggestions: [],
			rosterFailed,
			attempts: 1,
			usage: [],
			lastArguments: null,
		};
		await writeCachedAnswer(kv, "key", outcome);
		return keys;
	}

	it("skips a refusal that lost a suggestion to a failed roster read", async () => {
		expect(await keysWritten(false)).toEqual(["key"]);
		expect(await keysWritten(true)).toEqual([]);
	});
});
