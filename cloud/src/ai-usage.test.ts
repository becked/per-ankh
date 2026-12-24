import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	costUsd,
	dailyCeilingFeatures,
	spendUsd,
	type UsageRow,
} from "./ai-usage";
import { buildArticleClefRequest } from "./articles/clef";
import { RESERVED_QUESTION_USAGE } from "./query/ask-usage";
import { buildClefRequest, clefReservedInputTokens } from "./screenshots/clef";
import { sourceFiles } from "./source-files";

// (`node:fs` / `import.meta.url` typed by test-node.d.ts — the worker tsconfig
// ships @cloudflare/workers-types only; this test runs on Vitest's Node pool.)

const CLASSIFIER_FEATURES = dailyCeilingFeatures("classifier");

describe("costUsd", () => {
	it("prices an ask's uncached input, cached input and output separately", () => {
		// 9,750 uncached at $0.30/M and 120 out at $1.20/M.
		expect(
			costUsd("ask", {
				inputTokens: 9750,
				cachedInputTokens: 0,
				outputTokens: 120,
			}),
		).toBeCloseTo(0.003069, 6);
		// The same call with 9,500 of its input cached at $0.006/M.
		expect(
			costUsd("ask", {
				inputTokens: 9750,
				cachedInputTokens: 9500,
				outputTokens: 120,
			}),
		).toBeCloseTo(0.000075 + 0.000057 + 0.000144, 6);
	});

	it("reserves about $0.012 a question", () => {
		expect(costUsd("ask", RESERVED_QUESTION_USAGE)).toBeCloseTo(0.0121, 4);
	});

	it("prices a classifier call on its input alone", () => {
		// 1M tokens at Clef's $0.24/M. Output is free.
		for (const feature of CLASSIFIER_FEATURES) {
			expect(
				costUsd(feature, {
					inputTokens: 1_000_000,
					cachedInputTokens: 0,
					outputTokens: 1_000_000,
				}),
			).toBeCloseTo(0.24, 6);
		}
	});
});

describe("spendUsd", () => {
	const row = (feature: UsageRow["feature"], input: number): UsageRow => ({
		feature,
		units: 1,
		input_tokens: input,
		cached_input_tokens: 0,
		output_tokens: 0,
	});
	const rows = [
		row("ask", 1_000_000),
		row("screenshot", 1_000_000),
		row("article_image", 1_000_000),
		row("article_text", 1_000_000),
	];

	it("sums every feature at its own model's price", () => {
		// $0.30 for the ask and $0.24 for each of the three Clef rows.
		expect(spendUsd(rows)).toBeCloseTo(0.3 + 3 * 0.24, 6);
	});

	it("sums only the features it is given", () => {
		expect(spendUsd(rows, CLASSIFIER_FEATURES)).toBeCloseTo(3 * 0.24, 6);
	});

	it("charges a feature it does not know at the highest known price", () => {
		// A row a newer Worker wrote, read after a rollback. The highest input
		// price is the ask model's $0.30/M, and the highest output price its
		// $1.20/M.
		expect(
			spendUsd([
				{
					feature: "newer_feature",
					units: 1,
					input_tokens: 1_000_000,
					cached_input_tokens: 0,
					output_tokens: 1_000_000,
				},
			]),
		).toBeCloseTo(0.3 + 1.2, 6);
	});
});

describe("dailyCeilingFeatures", () => {
	it("gives Explore ask and the momentum summary a ceiling each and the classifier features one between them", () => {
		expect(dailyCeilingFeatures("ask")).toEqual(["ask"]);
		expect(CLASSIFIER_FEATURES).toEqual([
			"screenshot",
			"article_image",
			"article_text",
		]);
		expect(dailyCeilingFeatures("momentum_summary")).toEqual([
			"momentum_summary",
		]);
	});
});

describe("clefReservedInputTokens", () => {
	it("reserves the image cap on top of the request's text", () => {
		const request = buildClefRequest("AAAA");
		const text = clefReservedInputTokens({ ...request, images: [] });
		// The image's bytes are not text: a larger image reserves the same.
		expect(clefReservedInputTokens(request)).toBe(text + 1024);
		expect(clefReservedInputTokens(buildClefRequest("A".repeat(4000)))).toBe(
			text + 1024,
		);
	});

	it("grows with the article's text, a token per byte", () => {
		const empty = clefReservedInputTokens(buildArticleClefRequest(""));
		expect(
			clefReservedInputTokens(buildArticleClefRequest("a".repeat(500))),
		).toBe(empty + 500);
		// Three UTF-8 bytes per character, where the string's length says one.
		expect(
			clefReservedInputTokens(buildArticleClefRequest("石".repeat(500))),
		).toBe(empty + 1500);
	});
});

// Every model call goes through runMetered, so the `AI` binding is read in
// ai-usage.ts and nowhere else. A call site that reached the binding directly
// would spend outside both budgets.
//
// This catches a property access and a destructure. A binding handed on under
// another name is out of a regex's reach — call through runMetered because the
// budget depends on it, not because this test can see you.
const AI_BINDING_RE = /\.AI\b|\{[^}]*\bAI\b[^}]*\}\s*=\s*env\b/;
const SRC_DIR = new URL(".", import.meta.url);

describe("the AI binding", () => {
	it("is read only by the ledger", () => {
		const found = sourceFiles(SRC_DIR).filter((rel) =>
			AI_BINDING_RE.test(readFileSync(new URL(rel, SRC_DIR), "utf8")),
		);
		expect(
			found,
			`The Workers AI binding must be called through runMetered\n` +
				`(cloud/src/ai-usage.ts), which reserves the call in the ai_usage\n` +
				`ledger and refuses it once a budget is spent.`,
		).toEqual(["ai-usage.ts"]);
	});
});
