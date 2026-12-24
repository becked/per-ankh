import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DAILY_CEILINGS } from "./ai-usage";
import { RATE_LIMITED_EVENT_TYPES } from "./games";

// (`node:fs` / `import.meta.url` typed by test-node.d.ts, as in
// routes-doc.test.ts.)

// Drift guard: the rate-limit table in docs/api-reference.md must have a row
// for every `events` bucket and name every AI budget. A row's first cell names
// the buckets the limit counts, each in backticks: event types from
// RATE_LIMITED_EVENT_TYPES, or `ai_usage` for the limits that read the
// `ai_usage` table. Adding an event type fails this until the table has a row
// for it. Adding a daily AI ceiling fails it until the spend row names the
// ceiling's var. The article publish caps and the slug rename cooldown count
// other tables, so this does not check them.

const DOC_PATH = new URL("../../docs/api-reference.md", import.meta.url);

// The table's data rows, as arrays of trimmed cells: every `|` line between the
// `### Rate limiting` heading and the next heading, minus the header row and
// its separator.
function rateLimitRows(): string[][] {
	const md = readFileSync(DOC_PATH, "utf8");
	const section = md.split(/^### Rate limiting$/m)[1] ?? "";
	const body = section.split(/^#{2,3} /m)[0];
	return body
		.split("\n")
		.filter((line) => line.startsWith("|"))
		.slice(2)
		.map((line) =>
			line
				.split("|")
				.slice(1, -1)
				.map((cell) => cell.trim()),
		);
}

const backticked = (cell: string): string[] =>
	[...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]);

describe("api-reference.md rate-limit table", () => {
	const rows = rateLimitRows();
	const buckets = new Set(rows.flatMap((row) => backticked(row[0] ?? "")));

	it("finds the table", () => {
		expect(rows.length).toBeGreaterThan(0);
	});

	it("has a row for every event type a limit counts", () => {
		const missing = RATE_LIMITED_EVENT_TYPES.filter((t) => !buckets.has(t));
		expect(
			missing,
			`Event types with no row in the rate-limit table:\n${missing.join("\n")}`,
		).toEqual([]);
	});

	it("names no bucket that is not a limit", () => {
		const known = new Set<string>([...RATE_LIMITED_EVENT_TYPES, "ai_usage"]);
		const extra = [...buckets].filter((b) => !known.has(b)).sort();
		expect(
			extra,
			`Rate-limit table rows name buckets no limit counts:\n${extra.join("\n")}`,
		).toEqual([]);
	});

	it("has the ai_usage question limits and every AI budget", () => {
		const aiRows = rows.filter((row) =>
			backticked(row[0] ?? "").includes("ai_usage"),
		);
		const questions = aiRows.find((row) => row[0].includes("(questions)"));
		const spend = aiRows.find((row) => row[0].includes("(spend)"));
		expect(questions, "no `ai_usage` (questions) row").toBeDefined();
		expect(spend, "no `ai_usage` (spend) row").toBeDefined();

		// Each daily ceiling's var is named after the ceiling
		// (ai-usage.ts, aiBudgets).
		const spendNames = new Set((spend ?? []).flatMap(backticked));
		const vars = [
			"AI_MONTHLY_BUDGET_USD",
			...DAILY_CEILINGS.map((c) => `${c.toUpperCase()}_DAILY_BUDGET_CENTS`),
		];
		const missing = vars.filter((v) => !spendNames.has(v));
		expect(
			missing,
			`AI budgets the \`ai_usage\` (spend) row does not name:\n${missing.join("\n")}`,
		).toEqual([]);
	});
});
