// The momentum summary eval (issue #406): runs the two-human games in
// test-data/saves/ through Workers AI and reports, per model and reasoning
// effort, how many replies passed the checks, what each game cost and how long
// each call took against the waitUntil limit.
//
// The summary's model, effort, daily ceiling and call deadline
// (SUMMARY_MODEL, SUMMARY_REASONING_EFFORT, MOMENTUM_SUMMARY_DAILY_BUDGET_CENTS,
// SUMMARY_CALL_DEADLINE_MS) come from this report. The request is not written
// here: the prompt, the tool, the input builder and the checks are imported
// from cloud/src/momentum-summary/summary.ts, the module the Worker calls the
// model through. An edit to any of them invalidates the numbers, and
// re-running this is how the new ones are found.
//
// THE GAMES: every save in the directory that the Overview tab draws a curve
// for (exactly two humans, a curve the scorer accepts), parsed with the current
// parser, in file-name order. `--limit N` takes N of them spread evenly over
// that order, so a given corpus always yields the same set. A worktree has no
// saves of its own: pass `--saves` the primary checkout's test-data/saves.
//
// What code cannot check is read by hand: `--show` prints every game's
// headline and sentences, which is the sample to read for causal wording and
// for tone. The output carries player names; it stays on this machine.
//
// COST is computed from each response's `usage`, with every input token priced
// as uncached, as `npm run eval:ask` does. The cached-token count is reported
// beside it. WALL TIME is one call's, including any wait on a 429 retry; one
// call in flight at a time keeps those rare.
//
// AUTH: the Workers AI REST API with CLOUDFLARE_ACCOUNT_ID and
// CLOUDFLARE_AI_TOKEN (Workers AI Read and Edit), from the environment or the
// gitignored .env, as `npm run eval:ask` reads them. `--dry-run` needs neither
// and makes no call.
//
// Run: npm run eval:momentum-summary -- [--dry-run] [--saves DIR] [--limit n]
//        [--only text] [--model flash|pro] [--effort none,low] [--repeat n]
//        [--concurrency n] [--show] [--json]

import "dotenv/config";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
	ASK_MODEL_PRICES,
	ASK_MODELS,
	REASONING_EFFORTS,
	type ReasoningEffort,
} from "../cloud/src/query/ask";
import {
	buildSummaryInputs,
	reservedUsage,
	SUMMARY_CALL_DEADLINE_MS,
	SUMMARY_SESSION_AFFINITY,
	SUMMARY_SYSTEM_PROMPT,
	SUMMARY_TOOL,
	summaryInputFromBlob,
	writeSummary,
	type StoredSummary,
	type SummaryBlob,
	type SummaryInput,
	type SummaryModelInputs,
} from "../cloud/src/momentum-summary/summary";
import { MAX_SWINGS } from "../cloud/src/momentum-swings";
import { WAIT_UNTIL_LIMIT_MS } from "../src/lib/momentum-summary/limits";
import { extractXmlFromZip } from "../src/lib/parser/extract-zip";
import {
	parseActivePlayerIndex,
	parseSaveXml,
} from "../src/lib/parser/parse-xml";
import { extractAllGameData } from "../src/lib/parser/parsers/index";
import { PARSER_VERSION } from "../src/lib/parser/types";
import {
	flagInt,
	flagPositiveInt,
	flagString,
	parseFlags,
	printJson,
} from "./lib/cli";
import { bold, dim, info, printTable, warn, type Column } from "./lib/format";
import {
	runWorkersAi,
	workersAiCredentials,
	type WorkersAiCredentials,
} from "./lib/workers-ai";

type ModelName = keyof typeof ASK_MODELS;

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_SAVES = resolve(REPO_ROOT, "test-data/saves");

// ─── The games ──────────────────────────────────────────────────────────────

interface EvalGame {
	file: string;
	input: SummaryInput;
}

function loadGames(dir: string, only: string | undefined): EvalGame[] {
	let files: string[];
	try {
		files = readdirSync(dir)
			.filter((f) => f.endsWith(".zip"))
			.sort();
	} catch {
		files = [];
	}
	if (files.length === 0) {
		throw new Error(
			`No saves in ${dir}. A worktree has none of its own: pass --saves with the primary checkout's test-data/saves.`,
		);
	}
	const games: EvalGame[] = [];
	for (const file of files) {
		if (only && !file.includes(only)) continue;
		try {
			const buf = readFileSync(resolve(dir, file));
			const { xml, entryName } = extractXmlFromZip(
				buf.buffer.slice(
					buf.byteOffset,
					buf.byteOffset + buf.byteLength,
				) as ArrayBuffer,
			);
			const data = extractAllGameData(
				parseSaveXml(xml),
				parseActivePlayerIndex(xml),
				entryName,
			);
			const input = summaryInputFromBlob(data as unknown as SummaryBlob);
			if (input) games.push({ file, input });
		} catch (e) {
			warn(`${file}: ${e instanceof Error ? e.message : String(e)}`);
		}
	}
	return games;
}

// N games spread evenly over the list, first included.
function spread<T>(items: T[], n: number | undefined): T[] {
	if (n == null || n >= items.length) return items;
	return Array.from(
		{ length: n },
		(_, i) => items[Math.floor((i * items.length) / n)],
	);
}

// ─── The model call ─────────────────────────────────────────────────────────

// As eval:ask: Workers AI answers 429 at the account's per-minute inference
// rate, and the waits are long enough for a minute's window to move.
const RETRY_DELAYS_MS = [5000, 15000, 30000, 60000];

function runModel(
	model: string,
	inputs: SummaryModelInputs,
	credentials: WorkersAiCredentials,
): Promise<unknown> {
	return runWorkersAi(credentials, {
		model,
		body: inputs,
		label: model,
		retryDelaysMs: RETRY_DELAYS_MS,
		headers: { "x-session-affinity": SUMMARY_SESSION_AFFINITY },
	});
}

interface GameRun {
	model: ModelName;
	effort: ReasoningEffort;
	file: string;
	turningPoints: number;
	pass: boolean;
	// The check's message when the reply failed one.
	failure: string | null;
	summary: StoredSummary | null;
	arguments: string | null;
	inputTokens: number;
	cachedInputTokens: number;
	outputTokens: number;
	costUncached: number;
	ms: number;
	error?: string;
}

// Every input token priced as uncached, as eval:ask's cost is. Read from
// ASK_MODEL_PRICES rather than the ledger's costUsd, which prices only the
// shipped model.
function cost(model: ModelName, input: number, output: number): number {
	const p = ASK_MODEL_PRICES[model];
	return (input * p.input + output * p.output) / 1e6;
}

async function runOne(
	model: ModelName,
	effort: ReasoningEffort,
	game: EvalGame,
	credentials: WorkersAiCredentials,
): Promise<GameRun> {
	const started = Date.now();
	const base = {
		model,
		effort,
		file: game.file,
		turningPoints: game.input.stretches.length,
	};
	try {
		const outcome = await writeSummary(game.input, {
			callModel: (inputs) => runModel(ASK_MODELS[model], inputs, credentials),
			effort,
		});
		const usage = outcome.usage ?? {
			inputTokens: 0,
			cachedInputTokens: 0,
			outputTokens: 0,
		};
		return {
			...base,
			pass: outcome.kind === "done",
			failure: outcome.kind === "failed" ? outcome.message : null,
			summary: outcome.kind === "done" ? outcome.summary : null,
			arguments: outcome.arguments,
			inputTokens: usage.inputTokens,
			cachedInputTokens: usage.cachedInputTokens,
			outputTokens: usage.outputTokens,
			costUncached: cost(model, usage.inputTokens, usage.outputTokens),
			ms: Date.now() - started,
		};
	} catch (e) {
		return {
			...base,
			pass: false,
			failure: null,
			summary: null,
			arguments: null,
			inputTokens: 0,
			cachedInputTokens: 0,
			outputTokens: 0,
			costUncached: 0,
			ms: Date.now() - started,
			error: e instanceof Error ? e.message : String(e),
		};
	}
}

// One call in flight by default, as eval:ask: more reached the account's
// per-minute inference rate, and a wait on a 429 counts in the wall time.
const DEFAULT_CONCURRENCY = 1;

async function pool<T, R>(
	items: T[],
	concurrency: number,
	fn: (item: T) => Promise<R>,
): Promise<R[]> {
	const out: R[] = new Array(items.length);
	let next = 0;
	async function worker(): Promise<void> {
		while (next < items.length) {
			const i = next++;
			out[i] = await fn(items[i]);
		}
	}
	await Promise.all(
		Array.from({ length: Math.min(concurrency, items.length) }, worker),
	);
	return out;
}

// ─── Report ─────────────────────────────────────────────────────────────────

const usd = (n: number): string => `$${n.toFixed(5)}`;

function quantile(sorted: number[], f: number): number {
	return sorted.length === 0
		? 0
		: sorted[Math.min(sorted.length - 1, Math.ceil(f * sorted.length) - 1)];
}

function summarize(runs: GameRun[]): void {
	const groups = new Map<string, GameRun[]>();
	for (const r of runs) {
		const key = `${r.model}/${r.effort}`;
		groups.set(key, [...(groups.get(key) ?? []), r]);
	}
	const cols: Column[] = [
		{ header: "MODEL/EFFORT", width: 12 },
		{ header: "PASS", width: 7, align: "right" },
		{ header: "ERR", width: 4, align: "right" },
		{ header: "IN/G", width: 6, align: "right" },
		{ header: "CACHED/G", width: 8, align: "right" },
		{ header: "OUT/G", width: 6, align: "right" },
		{ header: "MEAN $/G", width: 10, align: "right" },
		{ header: "MAX $/G", width: 10, align: "right" },
		{ header: "P50 MS", width: 7, align: "right" },
		{ header: "P90 MS", width: 7, align: "right" },
		{ header: "MAX MS", width: 7, align: "right" },
		{ header: ">DEADLINE", width: 9, align: "right" },
		{ header: ">LIMIT", width: 6, align: "right" },
	];
	const rows: string[][] = [];
	for (const [key, group] of groups) {
		const ok = group.filter((r) => !r.error);
		const n = Math.max(ok.length, 1);
		const ms = ok.map((r) => r.ms).sort((a, b) => a - b);
		const mean = (f: (r: GameRun) => number): string =>
			String(Math.round(ok.reduce((s, r) => s + f(r), 0) / n));
		rows.push([
			key,
			`${group.filter((r) => r.pass).length}/${group.length}`,
			String(group.length - ok.length),
			mean((r) => r.inputTokens),
			mean((r) => r.cachedInputTokens),
			mean((r) => r.outputTokens),
			usd(ok.reduce((s, r) => s + r.costUncached, 0) / n),
			usd(Math.max(0, ...ok.map((r) => r.costUncached))),
			String(quantile(ms, 0.5)),
			String(quantile(ms, 0.9)),
			String(ms.at(-1) ?? 0),
			String(ms.filter((t) => t > SUMMARY_CALL_DEADLINE_MS).length),
			String(ms.filter((t) => t > WAIT_UNTIL_LIMIT_MS).length),
		]);
	}
	process.stdout.write("\n");
	printTable(cols, rows);
	process.stdout.write(
		dim(
			`\n$/G prices every input token as uncached. >DEADLINE counts calls over SUMMARY_CALL_DEADLINE_MS (${SUMMARY_CALL_DEADLINE_MS} ms), >LIMIT over the ${WAIT_UNTIL_LIMIT_MS} ms waitUntil limit.\n`,
		),
	);
}

function printFailures(runs: GameRun[]): void {
	const failed = runs.filter((r) => !r.pass);
	if (failed.length === 0) return;
	process.stdout.write(`\n${bold("Failures")}\n`);
	for (const r of failed) {
		process.stdout.write(
			`  ${r.model}/${r.effort} ${bold(r.file)} (${r.turningPoints} turning points)\n` +
				`    ${r.error ? `error: ${r.error}` : r.failure}\n`,
		);
	}
}

// The sample to read by hand: every headline and sentence, and the raw
// arguments of a reply that failed a check.
function printSample(runs: GameRun[]): void {
	process.stdout.write(`\n${bold("Sample")}\n`);
	for (const r of runs) {
		process.stdout.write(`\n${bold(`${r.model}/${r.effort} ${r.file}`)}\n`);
		if (r.summary) {
			process.stdout.write(`  ${r.summary.headline}\n`);
			for (const p of r.summary.points) {
				process.stdout.write(
					`  T${p.start_turn}–T${p.end_turn}  ${p.sentence}\n`,
				);
			}
		} else {
			process.stdout.write(
				`  ${dim(`failed: ${r.error ?? r.failure}`)}\n  ${r.arguments ?? ""}\n`,
			);
		}
	}
}

function printDryRun(games: EvalGame[]): void {
	const chars = games.map((g) => g.input.message.length).sort((a, b) => a - b);
	const reserved = games
		.map((g) => reservedUsage(buildSummaryInputs(g.input, "none")))
		.sort((a, b) => a.inputTokens - b.inputTokens);
	const points = games.map((g) => g.input.stretches.length);
	info(
		`${games.length} games, parsed at PARSER_VERSION ${PARSER_VERSION}. Turning points: ${points.filter((n) => n === MAX_SWINGS).length} with ${MAX_SWINGS}, ${points.filter((n) => n > 0 && n < MAX_SWINGS).length} with fewer, ${points.filter((n) => n === 0).length} with none.`,
	);
	info(
		`System prompt ${SUMMARY_SYSTEM_PROMPT.length} characters. Tool ${JSON.stringify(SUMMARY_TOOL).length}.`,
	);
	info(
		`User message: median ${quantile(chars, 0.5)} characters, 90th percentile ${quantile(chars, 0.9)}, maximum ${chars.at(-1) ?? 0}.`,
	);
	const worst = reserved.at(-1);
	if (worst) {
		info(
			`Reserved per attempt (worst case): median ${quantile(
				reserved.map((r) => r.inputTokens),
				0.5,
			)} input tokens, maximum ${worst.inputTokens}, and ${worst.outputTokens} output.`,
		);
		for (const model of Object.keys(ASK_MODELS) as ModelName[]) {
			info(
				`  ${model}: at most ${usd(cost(model, worst.inputTokens, worst.outputTokens))} for the largest game's attempt.`,
			);
		}
	}
}

// ─── Main ───────────────────────────────────────────────────────────────────

function printHelp(): void {
	process.stdout.write(
		[
			"npm run eval:momentum-summary -- [flags]",
			"",
			"  --dry-run          Parse the games and print the input sizes; no API calls",
			`  --saves DIR        The save directory (default: ${DEFAULT_SAVES})`,
			"  --limit N          N of the games, spread evenly over file-name order",
			"  --only TEXT        Only saves whose file name contains TEXT",
			"  --model M          flash | pro (default: both)",
			"  --effort E[,E]     Reasoning efforts to try: none, low, high, max (default: none,low)",
			"  --repeat N         Run each game N times (default 1)",
			"  --concurrency N    Calls in flight at once (default 1)",
			"  --show             Print every headline and sentence, for the manual read",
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

	// Checked before the saves are parsed, which takes a couple of minutes.
	const credentials =
		flags["dry-run"] === true ? null : workersAiCredentials("parse the games");

	const dir = resolve(flagString(flags, "saves") ?? DEFAULT_SAVES);
	const games = spread(
		loadGames(dir, flagString(flags, "only")),
		flagPositiveInt(flags, "limit"),
	);
	if (games.length === 0) throw new Error("No two-human game to run");

	if (credentials == null) {
		printDryRun(games);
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
	const repeats = flagInt(flags, "repeat", 1);

	const plan: { model: ModelName; effort: ReasoningEffort; game: EvalGame }[] =
		[];
	for (const model of models) {
		for (const effort of efforts) {
			for (let i = 0; i < repeats; i++) {
				for (const game of games) plan.push({ model, effort, game });
			}
		}
	}
	info(
		`${plan.length} calls: ${models.join(", ")} × ${efforts.join(", ")} × ${repeats} × ${games.length} games.`,
	);

	const concurrency = flagInt(flags, "concurrency", DEFAULT_CONCURRENCY);
	const runs = await pool(plan, concurrency, (p) =>
		runOne(p.model, p.effort, p.game, credentials),
	);

	if (flags.json === true) {
		printJson(runs);
		return;
	}
	summarize(runs);
	printFailures(runs);
	if (flags.show === true) printSample(runs);
}

main().catch((e: unknown) => {
	process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
	process.exit(1);
});
