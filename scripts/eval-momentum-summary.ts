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
// headline and sentences, each stretch's sentences from every run one under
// another, which is the sample to read for causal wording and for tone.
// The output carries player names; it stays on this machine.
//
// COST is computed from each response's `usage`, with every input token priced
// as uncached, as `npm run eval:ask` does. The cached-token count is reported
// beside it. LATENCY is the time of the attempt whose reply was read, from
// sending the request to reading the response. A wait before a retry, or for
// the rate limit, is not in it; RETRIES counts the attempts that were refused.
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
	type SummaryStretch,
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
import { escapeRegExp } from "../src/lib/utils/regex";
import {
	flagInt,
	flagPositiveInt,
	flagString,
	parseFlags,
	printJson,
} from "./lib/cli";
import { bold, dim, info, printTable, warn, type Column } from "./lib/format";
import {
	RateBucket,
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

// The account's rate limit on flash, measured on 2026-12-06 with this eval's
// requests: a burst of 20 calls, then one every 3 s. After 60 s idle a burst
// had 20 calls accepted, after about 33 s 11, after about 18 s 6. Calls in
// flight do not raise the rate, so a run of N calls takes at least
// (N - 20) * 3 s. The Worker's calls may draw on the same limit while a run
// takes all of it.
const RATE_BUCKET_CAPACITY = 20;
const RATE_BUCKET_REFILL_MS = 3000;

// A 429 still comes when something else spends the account's calls. The
// waits are long enough for the limit to refill several calls.
const RETRY_DELAYS_MS = [5000, 15000, 30000, 60000];

interface CallTiming {
	attempts: number;
	// The last attempt's, which is the one whose reply was read.
	ms: number;
}

function runModel(
	model: string,
	inputs: SummaryModelInputs,
	credentials: WorkersAiCredentials,
	bucket: RateBucket,
	timing: CallTiming,
): Promise<unknown> {
	return runWorkersAi(credentials, {
		model,
		body: inputs,
		label: model,
		retryDelaysMs: RETRY_DELAYS_MS,
		headers: { "x-session-affinity": SUMMARY_SESSION_AFFINITY },
		bucket,
		onAttempt: ({ ms }) => {
			timing.attempts++;
			timing.ms = ms;
		},
	});
}

interface GameRun {
	model: ModelName;
	effort: ReasoningEffort;
	repeat: number;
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
	// LATENCY: the last attempt's.
	ms: number;
	// Attempts refused before the last.
	retries: number;
	error?: string;
}

// Every input token priced as uncached, as eval:ask's cost is. Read from
// ASK_MODEL_PRICES rather than the ledger's costUsd, which prices only the
// shipped model.
function cost(model: ModelName, input: number, output: number): number {
	const p = ASK_MODEL_PRICES[model];
	return (input * p.input + output * p.output) / 1e6;
}

// One planned call: a game, on a model and effort.
interface PlannedCall {
	model: ModelName;
	effort: ReasoningEffort;
	repeat: number;
	game: EvalGame;
}

async function runOne(
	p: PlannedCall,
	credentials: WorkersAiCredentials,
	bucket: RateBucket,
): Promise<GameRun> {
	const { model, effort } = p;
	const timing: CallTiming = { attempts: 0, ms: 0 };
	const base = {
		model,
		effort,
		repeat: p.repeat,
		file: p.game.file,
		turningPoints: p.game.input.stretches.length,
	};
	try {
		const outcome = await writeSummary(p.game.input, {
			callModel: (inputs) =>
				runModel(ASK_MODELS[model], inputs, credentials, bucket, timing),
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
			ms: timing.ms,
			retries: Math.max(0, timing.attempts - 1),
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
			ms: timing.ms,
			retries: Math.max(0, timing.attempts - 1),
			error: e instanceof Error ? e.message : String(e),
		};
	}
}

// The rate bucket paces the calls. Two in flight keep up with it at the
// shipped model's 2 to 3 s a call.
const DEFAULT_CONCURRENCY = 2;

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

interface Result {
	call: PlannedCall;
	run: GameRun;
}

const usd = (n: number): string => `$${n.toFixed(5)}`;

function quantile(sorted: number[], f: number): number {
	return sorted.length === 0
		? 0
		: sorted[Math.min(sorted.length - 1, Math.ceil(f * sorted.length) - 1)];
}

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
	const groups = new Map<string, T[]>();
	for (const item of items) {
		const k = key(item);
		groups.set(k, [...(groups.get(k) ?? []), item]);
	}
	return groups;
}

const runKey = (r: GameRun): string => `${r.model}/${r.effort}`;

function summarize(runs: GameRun[]): void {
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
		{ header: "RETRIES", width: 7, align: "right" },
		{ header: ">DEADLINE", width: 9, align: "right" },
		{ header: ">LIMIT", width: 6, align: "right" },
	];
	const rows: string[][] = [];
	for (const group of groupBy(runs, runKey).values()) {
		const ok = group.filter((r) => !r.error);
		const n = Math.max(ok.length, 1);
		const ms = ok.map((r) => r.ms).sort((a, b) => a - b);
		const mean = (f: (r: GameRun) => number): string =>
			String(Math.round(ok.reduce((s, r) => s + f(r), 0) / n));
		rows.push([
			`${group[0].model}/${group[0].effort}`,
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
			String(group.reduce((s, r) => s + r.retries, 0)),
			String(ms.filter((t) => t > SUMMARY_CALL_DEADLINE_MS).length),
			String(ms.filter((t) => t > WAIT_UNTIL_LIMIT_MS).length),
		]);
	}
	process.stdout.write("\n");
	printTable(cols, rows);
	process.stdout.write(
		dim(
			`\n$/G prices every input token as uncached. MS is the latency of the attempt whose reply was read. RETRIES counts refused attempts. >DEADLINE counts calls over SUMMARY_CALL_DEADLINE_MS (${SUMMARY_CALL_DEADLINE_MS} ms), >LIMIT over the ${WAIT_UNTIL_LIMIT_MS} ms waitUntil limit.\n`,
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

// ─── Counts ─────────────────────────────────────────────────────────────────

const HAPPENED = "What happened: ";

function happenedLine(stretch: SummaryStretch): string {
	const line = stretch.text.split("\n").find((l) => l.startsWith(HAPPENED));
	if (line == null) {
		throw new Error(`No "${HAPPENED}" line in stretch: ${stretch.text}`);
	}
	return line.slice(HAPPENED.length);
}

// What each change aims at, counted over a passed reply's points.
interface PointCounts {
	// The sentence opens with the "What happened" line as the input writes it,
	// up to its full stop.
	opensWithLine: boolean;
	// The side the "What happened" line opens with, written three or more
	// times. Counted as text, so "Babylonian" counts for "Babylonia".
	subject3: boolean;
	// One of the stretch's numbers in the first sentence, which ends at a full
	// stop or a semicolon.
	joined: boolean;
	meanwhile: boolean;
	// "its" more often than the "What happened" line writes it.
	its: boolean;
	// "its <number name>" after a side other than the one the number is.
	itsOtherSide: boolean;
}

const wordPattern = (name: string): RegExp =>
	new RegExp(
		`(?<![\\p{L}\\p{N}])${escapeRegExp(name)}(?![\\p{L}\\p{N}])`,
		"gu",
	);

const itsCount = (text: string): number =>
	(text.match(/\bits\b/gi) ?? []).length;

// Whether "its <number name>" comes after a side other than the one whose
// values the number is: the side named nearest before it. The checks read the
// values a sentence writes, not the side it gives them to.
function itsOtherSide(
	sentence: string,
	stretch: SummaryStretch,
	input: SummaryInput,
): boolean {
	const lastBefore = (label: string, at: number): number => {
		let last = -1;
		for (const m of sentence.matchAll(wordPattern(label))) {
			if ((m.index ?? 0) < at) last = m.index ?? 0;
		}
		return last;
	};
	return stretch.numbers.some((x) => {
		const mover = x.mover === "a" ? input.a.label : input.b.label;
		const its = new RegExp(`\\bits ${escapeRegExp(x.name)}\\b`, "gi");
		return [...sentence.matchAll(its)].some((m) => {
			const at = m.index ?? 0;
			const a = lastBefore(input.a.label, at);
			const b = lastBefore(input.b.label, at);
			if (a < 0 && b < 0) return false;
			return (a > b ? input.a.label : input.b.label) !== mover;
		});
	});
}

function countPoint(
	sentence: string,
	stretch: SummaryStretch,
	input: SummaryInput,
): PointCounts {
	const line = happenedLine(stretch);
	const subject = [input.a.label, input.b.label]
		.filter((l) => line.startsWith(l))
		.sort((x, y) => y.length - x.length)[0];
	const first = sentence.split(/(?<=[.!?;])\s+/)[0];
	return {
		opensWithLine: sentence.startsWith(line.replace(/\.$/, "")),
		subject3: subject != null && sentence.split(subject).length - 1 >= 3,
		joined: stretch.numbers.some(
			(x) => first.includes(x.from) || first.includes(x.to),
		),
		meanwhile: /\bmeanwhile\b/i.test(sentence),
		its: itsCount(sentence) > itsCount(line),
		itsOtherSide: itsOtherSide(sentence, stretch, input),
	};
}

function printCounts(results: Result[]): void {
	const cols: Column[] = [
		{ header: "MODEL/EFFORT", width: 12 },
		{ header: "POINTS", width: 6, align: "right" },
		{ header: "OPENS WITH LINE", width: 15, align: "right" },
		{ header: "SUBJECT 3+", width: 10, align: "right" },
		{ header: "JOINED", width: 6, align: "right" },
		{ header: "MEANWHILE", width: 9, align: "right" },
		{ header: "ITS", width: 4, align: "right" },
		{ header: "ITS OTHER SIDE", width: 14, align: "right" },
	];
	const rows: string[][] = [];
	const flagged: string[] = [];
	for (const group of groupBy(results, (r) => runKey(r.run)).values()) {
		const counts: PointCounts[] = [];
		for (const { call, run } of group) {
			run.summary?.points.forEach((p, k) => {
				const { input } = call.game;
				const c = countPoint(p.sentence, input.stretches[k], input);
				counts.push(c);
				if (c.itsOtherSide) {
					flagged.push(
						`  ${run.file} T${p.start_turn}–T${p.end_turn}\n    ${p.sentence}`,
					);
				}
			});
		}
		const n = (f: (c: PointCounts) => boolean): string =>
			String(counts.filter(f).length);
		rows.push([
			`${group[0].run.model}/${group[0].run.effort}`,
			String(counts.length),
			n((c) => c.opensWithLine),
			n((c) => c.subject3),
			n((c) => c.joined),
			n((c) => c.meanwhile),
			n((c) => c.its),
			n((c) => c.itsOtherSide),
		]);
	}
	process.stdout.write(
		`\n${bold("Counts")} ${dim("(points of passed replies)")}\n`,
	);
	printTable(cols, rows);
	if (flagged.length > 0) {
		process.stdout.write(`\n${bold('"its" after the other side')}\n`);
		process.stdout.write(`${flagged.join("\n")}\n`);
	}
}

// ─── The sample ─────────────────────────────────────────────────────────────

function replyPoints(run: GameRun): { headline: string; points: unknown[] } {
	let args: unknown;
	try {
		args = JSON.parse(run.arguments ?? "");
	} catch {
		args = null;
	}
	const record =
		args != null && typeof args === "object"
			? (args as Record<string, unknown>)
			: {};
	return {
		headline: typeof record.headline === "string" ? record.headline : "",
		points: Array.isArray(record.points) ? record.points : [],
	};
}

// A refused reply's sentence for stretch `k`, from its raw arguments.
function refusedSentence(run: GameRun, k: number): string {
	const point = replyPoints(run).points.find(
		(p) =>
			p != null &&
			typeof p === "object" &&
			(p as Record<string, unknown>).stretch === k + 1,
	) as Record<string, unknown> | undefined;
	return typeof point?.sentence === "string" ? point.sentence : "";
}

// The sample to read by hand, by game and stretch: every run's headline, then
// for each stretch its "What happened" line as summary.ts writes it and every
// run's sentence for it, one under another. A refused reply's text is read
// from its raw arguments.
function printSample(results: Result[], label: (r: GameRun) => string): void {
	const width = Math.max(...results.map((r) => label(r.run).length));
	const tag = (r: GameRun): string =>
		width > 0 ? `${label(r).padEnd(width)}  ` : "";
	process.stdout.write(`\n${bold("Sample")}\n`);
	for (const [file, group] of groupBy(results, (r) => r.call.game.file)) {
		process.stdout.write(`\n${bold(file)}\n`);
		for (const { run } of group) {
			const text = run.summary
				? run.summary.headline
				: `${dim(`(${run.error ? `error: ${run.error}` : `refused: ${run.failure}`})`)} ${replyPoints(run).headline}`;
			process.stdout.write(`  ${tag(run)}${text}\n`);
		}
		group[0].call.game.input.stretches.forEach((stretch, k) => {
			process.stdout.write(
				`\n  T${stretch.swing.startTurn}–T${stretch.swing.endTurn}  ${dim(`${HAPPENED}${happenedLine(stretch)}`)}\n`,
			);
			for (const { run } of group) {
				const text = run.summary
					? run.summary.points[k].sentence
					: `${dim("(refused)")} ${refusedSentence(run, k)}`;
				process.stdout.write(`  ${tag(run)}${text}\n`);
			}
		});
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
			`  --concurrency N    Calls in flight at once (default ${DEFAULT_CONCURRENCY})`,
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

	// Checked before the saves are parsed, which takes a while.
	const credentials =
		flags["dry-run"] === true ? null : workersAiCredentials("parse the games");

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

	const plan: PlannedCall[] = [];
	for (const model of models) {
		for (const effort of efforts) {
			for (let repeat = 0; repeat < repeats; repeat++) {
				for (const game of games) plan.push({ model, effort, repeat, game });
			}
		}
	}
	info(
		`${plan.length} calls: ${models.join(", ")} × ${efforts.join(", ")} × ${repeats} × ${games.length} games. At the account's rate this takes at least ${Math.ceil((Math.max(0, plan.length - RATE_BUCKET_CAPACITY) * RATE_BUCKET_REFILL_MS) / 60_000)} minutes.`,
	);

	const concurrency = flagInt(flags, "concurrency", DEFAULT_CONCURRENCY);
	const bucket = new RateBucket(RATE_BUCKET_CAPACITY, RATE_BUCKET_REFILL_MS);
	const replies = await pool(plan, concurrency, (p) =>
		runOne(p, credentials, bucket),
	);
	const results: Result[] = plan.map((call, i) => ({ call, run: replies[i] }));
	const runs = results.map((r) => r.run);

	if (flags.json === true) {
		printJson(runs);
		return;
	}
	summarize(runs);
	printFailures(runs);
	printCounts(results);
	if (flags.show === true) {
		const label = (r: GameRun): string =>
			[
				models.length * efforts.length > 1 ? `${r.model}/${r.effort}` : "",
				repeats > 1 ? `r${r.repeat + 1}` : "",
			]
				.filter((x) => x !== "")
				.join(" ");
		printSample(results, label);
	}
}

main().catch((e: unknown) => {
	process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
	process.exit(1);
});
