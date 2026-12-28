// The Explore ask eval (issue #380): runs the test set in
// scripts/eval-query-ask-questions.ts through Workers AI and reports, per model
// and reasoning effort, how many questions came back right and what each one
// cost.
//
// The ask endpoint's model, effort and temperature (ASK_MODEL,
// ASK_REASONING_EFFORT, ASK_TEMPERATURE) come from this report, and so does
// the cost per call that cloud/wrangler.toml derives the ask limits from. The
// request is not written here: the prompt, the tool, the retry and the checks
// are imported from cloud/src/query/ask.ts, the module the endpoint calls the
// model through. An edit to the prompt or the tool invalidates the numbers,
// and re-running this is how the new ones are found.
//
// A question passes when the ask path's outcome is the expected one: one of
// its canonical selections, an "unsupported" reply, or a refusal. An
// "unsupported" reason written in the prompt's own terms (REASON_JARGON) fails
// whatever was expected, because a player reads it. Player and tournament names
// resolve against the fixture rosters in the test set, not against D1.
//
// COST is computed from each response's `usage`, with every input token priced
// as uncached. Cached input costs 1/50 of uncached on Flash and 1/30 on Pro,
// and Workers AI documents no cache lifetime, so a limit sized on the cached
// price could be off by that factor. The cached-token count is reported beside
// it. A retry is a second call and a second cost. The endpoint's count limits
// treat a retry as part of its question, and only the monthly budget adds its
// tokens.
//
// AUTH: the Workers AI REST API with CLOUDFLARE_ACCOUNT_ID and
// CLOUDFLARE_AI_TOKEN (Workers AI Read and Edit), from the environment or the
// gitignored .env, as `npm run eval:screenshots` reads them. `--dry-run` needs
// neither and makes no call.
//
// Run: npm run eval:ask -- [--dry-run] [--model flash|pro] [--effort none,low]
//                          [--temperature unset,0] [--repeat n] [--only id]
//                          [--concurrency n] [--json]

import "dotenv/config";

import {
	ASK_MODEL_PRICES,
	ASK_MODELS,
	ASK_SESSION_AFFINITY,
	ASK_SYSTEM_PROMPT,
	ASK_TEMPERATURE,
	ASK_TOOL,
	REASONING_EFFORTS,
	askQuestion,
	type AskModelInputs,
	type AskOutcome,
	type ReasoningEffort,
} from "../cloud/src/query/ask";
import { canonicalSelection, parseSelection } from "../cloud/src/query/select";
import {
	FIXTURE_PLAYERS,
	FIXTURE_TOURNAMENTS,
	QUESTIONS,
	type EvalQuestion,
	type Expected,
} from "./eval-query-ask-questions";
import { flagInt, flagString, parseFlags, printJson } from "./lib/cli";
import { bold, dim, info, printTable, warn, type Column } from "./lib/format";
import { mapLimit } from "./lib/map-limit";
import {
	RATE_LIMIT_RETRY_DELAYS_MS,
	runWorkersAi,
	uncachedCostUsd,
	workersAiCredentials,
	type WorkersAiCredentials,
} from "./lib/workers-ai";

type ModelName = keyof typeof ASK_MODELS;

// ─── The model call ─────────────────────────────────────────────────────────

function runModel(
	model: string,
	inputs: AskModelInputs,
	credentials: WorkersAiCredentials,
): Promise<unknown> {
	return runWorkersAi(credentials, {
		model,
		body: inputs,
		label: model,
		retryDelaysMs: RATE_LIMIT_RETRY_DELAYS_MS,
		headers: { "x-session-affinity": ASK_SESSION_AFFINITY },
	});
}

// ─── Scoring ────────────────────────────────────────────────────────────────

// Words the prompt uses to explain selections to the model, which mean nothing
// to the player who reads the reason.
const REASON_JARGON =
	/\b(ratios?|counts?|measures?|selections?|sources?|dimensions?|filters?|rows?|keys?)\b/i;

function reasonJargon(outcome: AskOutcome): string | null {
	if (outcome.kind !== "unsupported") return null;
	return REASON_JARGON.exec(outcome.reason)?.[0] ?? null;
}

function passes(expected: Expected, outcome: AskOutcome): boolean {
	if (reasonJargon(outcome) !== null) return false;
	if ("selections" in expected) {
		return (
			outcome.kind === "selection" &&
			expected.selections.includes(outcome.canonical)
		);
	}
	if ("unsupported" in expected) {
		const { suggests } = expected;
		return (
			outcome.kind === "unsupported" &&
			(suggests === undefined ||
				(suggests.length === 0
					? outcome.suggestions.length === 0
					: outcome.suggestions.some((s) => suggests.includes(s.canonical))))
		);
	}
	return outcome.kind !== "selection";
}

function expectedLabel(expected: Expected): string {
	if ("selections" in expected) return expected.selections[0];
	if ("unsupported" in expected) {
		const { suggests } = expected;
		if (suggests === undefined) return "unsupported";
		return `unsupported, suggesting ${suggests[0] ?? "nothing"}`;
	}
	return "refused";
}

function outcomeLabel(outcome: AskOutcome): string {
	switch (outcome.kind) {
		case "selection":
			return outcome.canonical;
		case "unsupported": {
			const jargon = reasonJargon(outcome);
			return [
				`unsupported: ${outcome.reason}`,
				...(jargon === null ? [] : [`jargon in the reason: "${jargon}"`]),
				...outcome.suggestions.map((s) => `suggests ${s.canonical}`),
			].join("\n             ");
		}
		case "failed":
			return `failed: ${outcome.message}`;
	}
}

// How many suggestions the model wrote with an "unsupported" reply, before the
// checks dropped any.
function suggestionsReturned(outcome: AskOutcome): number {
	if (outcome.kind !== "unsupported" || !outcome.lastArguments) return 0;
	const args = JSON.parse(outcome.lastArguments) as { suggestions?: unknown };
	return Array.isArray(args.suggestions) ? args.suggestions.length : 0;
}

interface QuestionRun {
	model: ModelName;
	effort: ReasoningEffort;
	// null when no temperature was sent, so the model's default applied.
	temperature: number | null;
	id: string;
	pass: boolean;
	outcome: string;
	expected: string;
	attempts: number;
	suggestionsReturned: number;
	suggestionsPassed: number;
	inputTokens: number;
	cachedInputTokens: number;
	outputTokens: number;
	costUncached: number;
	ms: number;
	error?: string;
}

function temperatureLabel(t: number | null): string {
	return t == null ? "t=unset" : `t=${t}`;
}

async function runOne(
	model: ModelName,
	effort: ReasoningEffort,
	temperature: number | null,
	q: EvalQuestion,
	credentials: WorkersAiCredentials,
	today: string,
): Promise<QuestionRun> {
	const started = Date.now();
	const base = {
		model,
		effort,
		temperature,
		id: q.id,
		expected: expectedLabel(q.expected),
	};
	try {
		const outcome = await askQuestion(q.question, {
			callModel: (inputs) => runModel(ASK_MODELS[model], inputs, credentials),
			loadRoster: async (vocabulary) =>
				vocabulary === "player" ? FIXTURE_PLAYERS : FIXTURE_TOURNAMENTS,
			today,
			effort,
			temperature,
		});
		const input = outcome.usage.reduce((n, u) => n + u.inputTokens, 0);
		const cached = outcome.usage.reduce((n, u) => n + u.cachedInputTokens, 0);
		const output = outcome.usage.reduce((n, u) => n + u.outputTokens, 0);
		return {
			...base,
			pass: passes(q.expected, outcome),
			outcome: outcomeLabel(outcome),
			attempts: outcome.attempts,
			suggestionsReturned: suggestionsReturned(outcome),
			suggestionsPassed:
				outcome.kind === "unsupported" ? outcome.suggestions.length : 0,
			inputTokens: input,
			cachedInputTokens: cached,
			outputTokens: output,
			costUncached: uncachedCostUsd(ASK_MODEL_PRICES[model], input, output),
			ms: Date.now() - started,
		};
	} catch (e) {
		return {
			...base,
			pass: false,
			outcome: "error",
			attempts: 0,
			suggestionsReturned: 0,
			suggestionsPassed: 0,
			inputTokens: 0,
			cachedInputTokens: 0,
			outputTokens: 0,
			costUncached: 0,
			ms: Date.now() - started,
			error: e instanceof Error ? e.message : String(e),
		};
	}
}

// One call in flight by default. Four reached the account's per-minute
// inference rate, and a 429 that outlasts the retries scores as an error.
const DEFAULT_CONCURRENCY = 1;

// ─── The test set's own check ───────────────────────────────────────────────

// Every expected selection must parse and already be canonical. A typo in the
// test set would otherwise fail every model the same way and read as a model
// failure.
function checkTestSet(): string[] {
	const problems: string[] = [];
	const ids = new Set<string>();
	for (const q of QUESTIONS) {
		if (ids.has(q.id)) problems.push(`${q.id}: duplicate id`);
		ids.add(q.id);
		const selections =
			"selections" in q.expected
				? q.expected.selections
				: "unsupported" in q.expected
					? (q.expected.suggests ?? [])
					: [];
		for (const s of selections) {
			const parsed = parseSelection(new URLSearchParams(s));
			if (!parsed.ok) {
				problems.push(`${q.id}: ${parsed.message}: ${s}`);
				continue;
			}
			const canonical = canonicalSelection(parsed.selection);
			if (canonical !== s) {
				problems.push(`${q.id}: not canonical. Expected ${canonical}`);
			}
		}
	}
	return problems;
}

// ─── Report ─────────────────────────────────────────────────────────────────

function usd(n: number): string {
	return `$${n.toFixed(5)}`;
}

function summarize(runs: QuestionRun[]): void {
	const groups = new Map<string, QuestionRun[]>();
	for (const r of runs) {
		const key = `${r.model}/${r.effort}/${temperatureLabel(r.temperature)}`;
		groups.set(key, [...(groups.get(key) ?? []), r]);
	}
	const cols: Column[] = [
		{ header: "MODEL/EFFORT/TEMP", width: 22 },
		{ header: "PASS", width: 7, align: "right" },
		{ header: "SEL", width: 5, align: "right" },
		{ header: "UNSUP", width: 5, align: "right" },
		// Suggestions that passed the checks, of those the model returned.
		{ header: "SUGG", width: 7, align: "right" },
		{ header: "ERR", width: 4, align: "right" },
		{ header: "RETRY", width: 5, align: "right" },
		{ header: "IN/Q", width: 7, align: "right" },
		{ header: "CACHED/Q", width: 8, align: "right" },
		{ header: "OUT/Q", width: 6, align: "right" },
		{ header: "MEAN $/Q", width: 10, align: "right" },
		{ header: "MAX $/Q", width: 10, align: "right" },
		{ header: "P50 MS", width: 7, align: "right" },
	];
	const rows: string[][] = [];
	for (const [key, group] of groups) {
		const ok = group.filter((r) => !r.error);
		const n = Math.max(ok.length, 1);
		const byKind = (kind: "selections" | "unsupported") =>
			group.filter((r) => {
				const q = QUESTIONS.find((x) => x.id === r.id);
				return q != null && kind in q.expected && r.pass;
			}).length;
		const total = (kind: "selections" | "unsupported") =>
			group.filter((r) => {
				const q = QUESTIONS.find((x) => x.id === r.id);
				return q != null && kind in q.expected;
			}).length;
		const ms = [...ok.map((r) => r.ms)].sort((a, b) => a - b);
		rows.push([
			key,
			`${group.filter((r) => r.pass).length}/${group.length}`,
			`${byKind("selections")}/${total("selections")}`,
			`${byKind("unsupported")}/${total("unsupported")}`,
			`${ok.reduce((s, r) => s + r.suggestionsPassed, 0)}/${ok.reduce((s, r) => s + r.suggestionsReturned, 0)}`,
			String(group.length - ok.length),
			String(ok.filter((r) => r.attempts > 1).length),
			String(Math.round(ok.reduce((s, r) => s + r.inputTokens, 0) / n)),
			String(Math.round(ok.reduce((s, r) => s + r.cachedInputTokens, 0) / n)),
			String(Math.round(ok.reduce((s, r) => s + r.outputTokens, 0) / n)),
			usd(ok.reduce((s, r) => s + r.costUncached, 0) / n),
			usd(Math.max(0, ...ok.map((r) => r.costUncached))),
			String(ms[Math.floor(ms.length / 2)] ?? 0),
		]);
	}
	process.stdout.write("\n");
	printTable(cols, rows);
	process.stdout.write(
		dim(
			"\n$/Q prices every input token as uncached and includes the retry where one ran.\n",
		),
	);
}

function printFailures(runs: QuestionRun[]): void {
	const failed = runs.filter((r) => !r.pass);
	if (failed.length === 0) return;
	process.stdout.write(`\n${bold("Misses")}\n`);
	for (const r of failed) {
		process.stdout.write(
			`  ${r.model}/${r.effort}/${temperatureLabel(r.temperature)} ${bold(r.id)} (${r.attempts} call${r.attempts === 1 ? "" : "s"})\n` +
				`    expected ${r.expected}\n` +
				`    got      ${r.error ? `error: ${r.error}` : r.outcome}\n`,
		);
	}
}

// ─── Main ───────────────────────────────────────────────────────────────────

function printHelp(): void {
	process.stdout.write(
		[
			"npm run eval:ask -- [flags]",
			"",
			"  --dry-run          Check the test set and print the prompt size; no API calls",
			"  --model M          flash | pro (default: both)",
			"  --effort E[,E]     Reasoning efforts to try: none, low, high, max (default: none,low)",
			`  --temperature T[,T] Temperatures to try; unset sends none, so the model's default applies (default: ${ASK_TEMPERATURE})`,
			"  --repeat N         Run each question N times (default 1)",
			"  --only ID          Run one question",
			"  --concurrency N    Calls in flight at once (default 1)",
			"  --json             Print every run as JSON",
			"",
			"Credentials: CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_AI_TOKEN (Workers AI Read + Edit).",
			"",
		].join("\n"),
	);
}

async function main(): Promise<void> {
	const { flags } = parseFlags(process.argv.slice(2));
	if (flags.help === true) {
		printHelp();
		return;
	}

	const problems = checkTestSet();
	if (problems.length > 0) {
		for (const p of problems) warn(p);
		throw new Error(`The test set has ${problems.length} problem(s)`);
	}

	const promptChars = ASK_SYSTEM_PROMPT.length;
	const toolChars = JSON.stringify(ASK_TOOL).length;
	if (flags["dry-run"] === true) {
		info(
			`Test set: ${QUESTIONS.length} questions, every expected selection canonical.`,
		);
		info(`System prompt: ${promptChars} characters. Tool: ${toolChars}.`);
		return;
	}

	const modelFlag = flagString(flags, "model");
	const models: ModelName[] = modelFlag
		? [modelFlag as ModelName]
		: ["flash", "pro"];
	for (const m of models) {
		if (!(m in ASK_MODELS)) throw new Error(`Unknown model: ${m}`);
	}
	const efforts = (flagString(flags, "effort") ?? "none,low").split(
		",",
	) as ReasoningEffort[];
	for (const e of efforts) {
		if (!REASONING_EFFORTS.includes(e)) {
			throw new Error(`Unknown effort: ${e}`);
		}
	}
	const temperatures = (
		flagString(flags, "temperature") ?? String(ASK_TEMPERATURE)
	)
		.split(",")
		.map((v): number | null => {
			if (v === "unset") return null;
			const t = Number(v);
			if (v.trim() === "" || !Number.isFinite(t) || t < 0) {
				throw new Error(`Unknown temperature: ${v}`);
			}
			return t;
		});
	const repeats = flagInt(flags, "repeat", 1);
	const only = flagString(flags, "only");
	const questions = only ? QUESTIONS.filter((q) => q.id === only) : QUESTIONS;
	if (questions.length === 0) throw new Error(`No question with id ${only}`);

	const credentials = workersAiCredentials("check the test set");
	const today = new Date().toISOString().slice(0, 10);

	const plan: {
		model: ModelName;
		effort: ReasoningEffort;
		temperature: number | null;
		q: EvalQuestion;
	}[] = [];
	for (const model of models) {
		for (const effort of efforts) {
			for (const temperature of temperatures) {
				for (let i = 0; i < repeats; i++) {
					for (const q of questions) {
						plan.push({ model, effort, temperature, q });
					}
				}
			}
		}
	}
	info(
		`${plan.length} questions: ${models.join(", ")} × ${efforts.join(", ")} × ${temperatures.map(temperatureLabel).join(", ")} × ${repeats} × ${questions.length}. ` +
			`System prompt ${promptChars} characters.`,
	);

	const concurrency = flagInt(flags, "concurrency", DEFAULT_CONCURRENCY);
	const runs = await mapLimit(plan, concurrency, (p) =>
		runOne(p.model, p.effort, p.temperature, p.q, credentials, today),
	);

	if (flags.json === true) {
		printJson(runs);
		return;
	}
	summarize(runs);
	printFailures(runs);
}

main().catch((e: unknown) => {
	process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
	process.exit(1);
});
