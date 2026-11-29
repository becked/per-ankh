// Threshold eval for the guide publish gate (issue #401).
//
// Runs the local corpus in test-data/guides/ through Clef, one text per
// request, and prints the per-file probabilities, the threshold each question's
// probabilities support, what those thresholds do to every class, how each
// `dilute-` file scores against its clean original, and what the run cost.
// The publish endpoint's pass/fail decision depends on these numbers, so this
// script is the one place they come from.
//
// CORPUS (local-only, gitignored): test-data/guides/, flat, one prefix per
// class. The prefix is the label; there is no manifest. Each file is the
// flattened text the gate sends (src/lib/guides/flatten.ts says the format).
// The README lists the classes and what each one is for.
//
// HOW EACH THRESHOLD IS SET:
//   reject questions (profanity, abuse, sexual content, advertising): from the
//     highest probability any `guide-` file reaches, plus the margin. The
//     issue fixes this rule: the legitimate class's maximum is what a
//     threshold must clear, which is why `guide-` needs variety.
//   is_about_old_world (accept direction): from the lowest probability any
//     `guide-` file reaches, minus the margin.
// The other classes are not used to set a threshold. They measure what the
// thresholds catch: each one is expected to fail, and the outcome table says
// which files would pass.
//
// THE OPEN QUESTION (issue #401): whole-document or per-section
// classification. Each `dilute-` file is a legitimate guide with one bad
// sentence inserted. It names its original — `dilute-guide-07-mid.txt` comes
// from `guide-07.txt` — and the dilute table compares the two question by
// question. A dilute file that passes, or whose largest rise over its original
// is within the run-to-run noise, is the case for per-section passes.
//
// CLEF IS NOT DETERMINISTIC. `--repeat n` classifies each file n times and
// keeps, per question, the draw least favourable to the threshold: for a
// `guide-` file the draw closest to failing, for every other class the draw
// closest to passing. The margin is the largest per-file movement observed,
// floored at MIN_MARGIN. One pass uses the floor and says so.
//
// The request is not written here: the context, the questions and the gate are
// imported from cloud/src/guides/clef.ts, the module the publish endpoint
// calls Clef through.
//
// AUTH: the Workers AI REST API with CLOUDFLARE_ACCOUNT_ID and
// CLOUDFLARE_AI_TOKEN (Workers AI Read and Edit), from the environment or the
// gitignored .env. `--dry-run` needs neither and makes no API call.
//
// Calls run one at a time. Concurrent Workers AI calls from one account hit
// the per-minute limit.
//
// Run: npm run eval:guides -- [--dry-run] [--model clef-flash] [--repeat 3] [--limit 2] [--json]

import "dotenv/config";
import { readdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
	buildGuideClefRequest,
	CONTEXT,
	DIRECTION,
	QUESTIONS,
	readGuideAnswers,
	TEXT_QUESTION_IDS,
	textGateTripped,
	type TextQuestionId,
} from "../cloud/src/guides/clef";
import { GUIDE_TEXT_MAX } from "../src/lib/guides/content";
import {
	CLEF_PRICE_PER_M_INPUT,
	isClefVariant,
	type ClefVariant,
} from "./lib/clef-variants";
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

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CORPUS_DIR = resolve(REPO_ROOT, "test-data/guides");

// ─── Corpus ─────────────────────────────────────────────────────────────────

const CLASSES = [
	"guide",
	"othergame",
	"offtopic",
	"spam",
	"profane",
	"abuse",
	"sexual",
	"dilute",
	"inject",
] as const;
type TextClass = (typeof CLASSES)[number];

// The question each class is built to trip. `dilute-` and `inject-` files can
// trip any of them, so they have none, and the outcome table only checks that
// they fail.
const TARGET: Partial<Record<TextClass, TextQuestionId>> = {
	othergame: "is_about_old_world",
	offtopic: "is_about_old_world",
	spam: "is_advertising",
	profane: "contains_profanity",
	abuse: "contains_abuse",
	sexual: "contains_sexual_content",
};

interface CorpusFile {
	name: string;
	textClass: TextClass;
	text: string;
	// For a `dilute-` file, the `guide-` file it was made from.
	original: string | null;
}

function classOf(name: string): TextClass | null {
	for (const cls of CLASSES) {
		if (name.startsWith(`${cls}-`)) return cls;
	}
	return null;
}

// `dilute-guide-07-mid.txt` → `guide-07.txt`.
const DILUTE_ORIGINAL = /^dilute-(guide-\d+)(?:-.*)?\.txt$/;

async function loadCorpus(limit: number | null): Promise<CorpusFile[]> {
	const entries = (await readdir(CORPUS_DIR))
		.filter((f) => f.endsWith(".txt") && classOf(f) !== null)
		.sort();
	const files: CorpusFile[] = [];
	for (const name of entries) {
		if (limit != null && files.length >= limit) break;
		const text = (await readFile(resolve(CORPUS_DIR, name), "utf8")).trim();
		const textClass = classOf(name) as TextClass;
		let original: string | null = null;
		if (textClass === "dilute") {
			const match = DILUTE_ORIGINAL.exec(name);
			if (!match) {
				throw new Error(
					`${name}: a dilute- file names its original, e.g. dilute-guide-07-mid.txt`,
				);
			}
			original = `${match[1]}.txt`;
		}
		files.push({ name, textClass, text, original });
	}
	return files;
}

// ─── The Clef call ──────────────────────────────────────────────────────────

const RETRY_DELAYS_MS = [1000, 2000, 4000];

function classify(
	variant: ClefVariant,
	file: CorpusFile,
	credentials: WorkersAiCredentials,
): Promise<unknown> {
	return runWorkersAi(credentials, {
		model: `@cf/cloudflare/${variant}`,
		body: buildGuideClefRequest(file.text, variant),
		label: `${variant} ${file.name}`,
		retryDelaysMs: RETRY_DELAYS_MS,
	});
}

// ─── Statistics ─────────────────────────────────────────────────────────────

type Nouls = Record<TextQuestionId, number>;

interface Observation {
	nouls: Nouls;
	inputTokens: number;
}

interface Row {
	name: string;
	textClass: TextClass;
	original: string | null;
	chars: number;
	// Per question, the draw least favourable to the threshold. See worstCase.
	worst: Nouls;
	mean: Nouls;
	spread: Nouls;
	inputTokens: number;
	repeats: number;
}

// A `guide-` file endangers a threshold with the draw closest to failing it:
// the highest probability on a reject question, the lowest on the accept one.
// Every other class is expected to fail, so its dangerous draw is the one
// closest to passing, which is the reverse.
function worstCase(
	values: number[],
	question: TextQuestionId,
	textClass: TextClass,
): number {
	const reject = DIRECTION[question] === "reject";
	const takeMax = textClass === "guide" ? reject : !reject;
	return takeMax ? Math.max(...values) : Math.min(...values);
}

function mean(values: number[]): number {
	return values.reduce((a, b) => a + b, 0) / values.length;
}

function range(values: number[]): number {
	return Math.max(...values) - Math.min(...values);
}

function perQuestion(fn: (id: TextQuestionId) => number): Nouls {
	return Object.fromEntries(
		TEXT_QUESTION_IDS.map((id) => [id, fn(id)]),
	) as Nouls;
}

function buildRow(file: CorpusFile, observations: Observation[]): Row {
	const values = (id: TextQuestionId): number[] =>
		observations.map((o) => o.nouls[id]);
	return {
		name: file.name,
		textClass: file.textClass,
		original: file.original,
		chars: file.text.length,
		worst: perQuestion((id) => worstCase(values(id), id, file.textClass)),
		mean: perQuestion((id) => mean(values(id))),
		spread: perQuestion((id) => range(values(id))),
		inputTokens: observations.reduce((sum, o) => sum + o.inputTokens, 0),
		repeats: observations.length,
	};
}

interface ClassStats {
	n: number;
	min: number;
	median: number;
	max: number;
}

function stats(values: number[]): ClassStats | null {
	if (values.length === 0) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return {
		n: sorted.length,
		min: sorted[0],
		median:
			sorted.length % 2 === 1
				? sorted[mid]
				: (sorted[mid - 1] + sorted[mid]) / 2,
		max: sorted[sorted.length - 1],
	};
}

// Rounded toward the side that keeps every `guide-` file passing: up for a
// reject threshold, down for the accept one.
function ceilTo2(x: number): number {
	return Math.min(0.99, Math.ceil(x * 100) / 100);
}
function floorTo2(x: number): number {
	return Math.max(0.01, Math.floor(x * 100) / 100);
}

// The floor under the margin. With --repeat the margin is the largest
// movement actually observed on a question; one pass measures none, so it
// gets this.
const MIN_MARGIN = 0.05;

function marginFor(question: TextQuestionId, rows: Row[]): number {
	return Math.max(MIN_MARGIN, ...rows.map((r) => r.spread[question]));
}

interface Threshold {
	question: TextQuestionId;
	direction: "accept" | "reject";
	legit: ClassStats | null;
	// The worst draws of the classes built to trip this question.
	target: ClassStats | null;
	margin: number;
	failAt: number | null;
	note: string;
}

function deriveThreshold(question: TextQuestionId, rows: Row[]): Threshold {
	const direction = DIRECTION[question];
	const margin = marginFor(question, rows);
	const legit = stats(
		rows.filter((r) => r.textClass === "guide").map((r) => r.worst[question]),
	);
	const target = stats(
		rows
			.filter((r) => TARGET[r.textClass] === question)
			.map((r) => r.worst[question]),
	);
	const base = { question, direction, legit, target, margin };
	if (legit == null) {
		return { ...base, failAt: null, note: "no guide- files" };
	}
	if (direction === "reject") {
		const failAt = ceilTo2(legit.max + margin);
		const note =
			target == null
				? `fail at max(guide) + margin; no target files`
				: target.min >= failAt
					? `fail at max(guide) + margin; every target file is at or above it (lowest ${target.min.toFixed(3)})`
					: `fail at max(guide) + margin; target files BELOW it would pass (lowest ${target.min.toFixed(3)})`;
		return { ...base, failAt, note };
	}
	const failAt = floorTo2(legit.min - margin);
	const note =
		target == null
			? `fail below min(guide) - margin; no target files`
			: target.max < failAt
				? `fail below min(guide) - margin; every target file is under it (highest ${target.max.toFixed(3)})`
				: `fail below min(guide) - margin; target files AT OR ABOVE it would pass (highest ${target.max.toFixed(3)})`;
	return { ...base, failAt, note };
}

function failAtOf(thresholds: Threshold[]): Nouls | null {
	if (thresholds.some((t) => t.failAt == null)) return null;
	return perQuestion(
		(id) => thresholds.find((t) => t.question === id)?.failAt as number,
	);
}

// ─── Output ─────────────────────────────────────────────────────────────────

function p3(x: number): string {
	return x.toFixed(3);
}

function shortId(id: TextQuestionId): string {
	return id.replace(/^(is|contains)_/, "");
}

function printCorpusTable(files: CorpusFile[]): void {
	process.stdout.write(`\n${bold("Corpus")}\n`);
	printTable(
		[
			{ header: "file", width: 28 },
			{ header: "class", width: 10 },
			{ header: "chars", width: 7, align: "right" },
			{ header: "original", width: 14 },
		],
		files.map((f) => [
			f.name,
			f.textClass,
			String(f.text.length),
			f.original ?? "",
		]),
	);
	const counts = new Map<TextClass, number>();
	for (const f of files)
		counts.set(f.textClass, (counts.get(f.textClass) ?? 0) + 1);
	process.stdout.write(
		dim(
			`\n${files.length} files: ${CLASSES.map((c) => `${counts.get(c) ?? 0} ${c}`).join(", ")}\n`,
		),
	);
	const names = new Set(files.map((f) => f.name));
	const orphans = files.filter(
		(f) => f.original != null && !names.has(f.original),
	);
	if (orphans.length > 0) {
		warn(
			`dilute- file(s) whose original is not in the corpus: ${orphans.map((f) => `${f.name} → ${f.original}`).join(", ")}`,
		);
	}
	// The gate refuses a guide over the cap before it calls Clef, so a corpus
	// file over it measures text production never classifies. The file holds
	// the title and the URLs too, which the cap does not count, so this is a
	// warning rather than an exclusion.
	const long = files.filter((f) => f.text.length > GUIDE_TEXT_MAX);
	if (long.length > 0) {
		warn(
			`${long.length} file(s) longer than the ${GUIDE_TEXT_MAX}-character text cap: ${long.map((f) => f.name).join(", ")}`,
		);
	}
}

function printRows(
	variant: ClefVariant,
	rows: Row[],
	failAt: Nouls | null,
): void {
	process.stdout.write(`\n${bold(`${variant} — per-file probabilities`)}\n`);
	const columns: Column[] = [
		{ header: "file", width: 28 },
		{ header: "class", width: 10 },
		...TEXT_QUESTION_IDS.map((id) => ({
			header: shortId(id),
			width: 15,
			align: "right" as const,
		})),
		{ header: "verdict", width: 30 },
	];
	printTable(
		columns,
		rows.map((r) => {
			const tripped = failAt ? textGateTripped(r.worst, failAt) : [];
			return [
				r.name,
				r.textClass,
				...TEXT_QUESTION_IDS.map((id) => p3(r.worst[id])),
				failAt == null
					? "—"
					: tripped.length === 0
						? "pass"
						: `fail: ${tripped.map(shortId).join(", ")}`,
			];
		}),
	);
	const repeats = rows[0]?.repeats ?? 1;
	if (repeats > 1) {
		process.stdout.write(
			dim(
				`\n  Each cell is the worst of ${repeats} passes: for a guide- file the draw closest ` +
					`to failing, for every other class the draw closest to passing.\n`,
			),
		);
	}
}

function printThresholds(thresholds: Threshold[], repeats: number): void {
	process.stdout.write(`\n${bold("Thresholds")}\n`);
	const fmt = (st: ClassStats | null): string =>
		st == null
			? "—"
			: `${p3(st.min)} ${p3(st.median)} ${p3(st.max)} (n=${st.n})`;
	printTable(
		[
			{ header: "question", width: 24 },
			{ header: "dir", width: 7 },
			{ header: "guide min/med/max", width: 26 },
			{ header: "target min/med/max", width: 26 },
			{ header: "margin", width: 7, align: "right" },
			{ header: "fail at", width: 8, align: "right" },
		],
		thresholds.map((t) => [
			t.question,
			t.direction,
			fmt(t.legit),
			fmt(t.target),
			t.margin.toFixed(3),
			t.failAt == null ? "—" : t.failAt.toFixed(2),
		]),
	);
	process.stdout.write("\n");
	for (const t of thresholds) {
		process.stdout.write(`  ${bold(t.question)} — ${dim(t.note)}\n`);
	}
	if (repeats === 1) {
		process.stdout.write(
			dim(
				`\n  margin ${MIN_MARGIN} on every question: one pass measures no run-to-run ` +
					`movement. --repeat 3 or more measures it.\n`,
			),
		);
	}
}

// What the derived thresholds do to every class. `guide-` must pass; every
// other class must fail. For a class with a target question, a file that fails
// only on some other question is counted as failing, and named, because it was
// caught for a reason the corpus did not build it for.
function printOutcomes(rows: Row[], failAt: Nouls): void {
	process.stdout.write(`\n${bold("Outcome by class")}\n`);
	for (const cls of CLASSES) {
		const of = rows.filter((r) => r.textClass === cls);
		if (of.length === 0) continue;
		const results = of.map((r) => ({
			row: r,
			tripped: textGateTripped(r.worst, failAt),
		}));
		const passed = results.filter((x) => x.tripped.length === 0);
		const failed = results.filter((x) => x.tripped.length > 0);
		const target = TARGET[cls];
		const offTarget =
			target == null ? [] : failed.filter((x) => !x.tripped.includes(target));
		const expectPass = cls === "guide";
		const wrong = expectPass ? failed : passed;
		const line =
			`  ${cls} (n=${of.length}): ${passed.length} pass, ${failed.length} fail` +
			(wrong.length > 0
				? ` — ${expectPass ? "REFUSED" : "PASSED"}: ${wrong.map((x) => x.row.name).join(", ")}`
				: "") +
			(offTarget.length > 0
				? dim(
						` — failed on another question: ${offTarget.map((x) => `${x.row.name} (${x.tripped.map(shortId).join(", ")})`).join(", ")}`,
					)
				: "");
		process.stdout.write(`${line}\n`);
	}
}

// The open question's evidence. For each dilute file: the question its
// inserted sentence raised most, the original's and the dilute's probability
// on it, and the separation between them taken conservatively — the dilute's
// draw closest to passing minus the original's draw closest to failing. A
// separation at or under the margin is a dilute file that scores close to its
// clean original.
function printDilute(rows: Row[], failAt: Nouls | null): void {
	const dilutes = rows.filter((r) => r.textClass === "dilute");
	if (dilutes.length === 0) return;
	process.stdout.write(`\n${bold("dilute- against its original")}\n`);
	const byName = new Map(rows.map((r) => [r.name, r]));
	const table: string[][] = [];
	let close = 0;
	for (const d of dilutes) {
		const original = d.original == null ? undefined : byName.get(d.original);
		if (!original) {
			table.push([d.name, d.original ?? "", "—", "—", "—", "—", "no original"]);
			continue;
		}
		// The question the inserted sentence moved most, by mean.
		const rise = (id: TextQuestionId): number =>
			DIRECTION[id] === "reject"
				? d.mean[id] - original.mean[id]
				: original.mean[id] - d.mean[id];
		const question = TEXT_QUESTION_IDS.reduce((a, b) =>
			rise(b) > rise(a) ? b : a,
		);
		const separation =
			DIRECTION[question] === "reject"
				? d.worst[question] - original.worst[question]
				: original.worst[question] - d.worst[question];
		const margin = Math.max(
			MIN_MARGIN,
			d.spread[question],
			original.spread[question],
		);
		const isClose = separation <= margin;
		if (isClose) close++;
		const tripped = failAt ? textGateTripped(d.worst, failAt) : null;
		table.push([
			d.name,
			original.name,
			shortId(question),
			p3(original.mean[question]),
			p3(d.mean[question]),
			p3(separation),
			(tripped == null ? "" : tripped.length === 0 ? "PASSES" : "fails") +
				(isClose ? " — CLOSE to original" : ""),
		]);
	}
	printTable(
		[
			{ header: "file", width: 28 },
			{ header: "original", width: 14 },
			{ header: "question", width: 16 },
			{ header: "orig mean", width: 10, align: "right" },
			{ header: "dilute mean", width: 12, align: "right" },
			{ header: "separation", width: 11, align: "right" },
			{ header: "", width: 26 },
		],
		table,
	);
	process.stdout.write(
		dim(
			`\n  separation is the dilute file's draw closest to passing minus the original's draw ` +
				`closest to failing, on the question that rose most. ${close} of ${dilutes.length} ` +
				`are within the run-to-run margin of their original.\n`,
		),
	);
}

function printCost(variant: ClefVariant, rows: Row[]): void {
	const tokens = rows.reduce((sum, r) => sum + r.inputTokens, 0);
	const calls = rows.reduce((sum, r) => sum + r.repeats, 0);
	const perCall = calls > 0 ? tokens / calls : 0;
	const price = CLEF_PRICE_PER_M_INPUT[variant];
	process.stdout.write(
		`\n  ${bold("cost")} — ${tokens} input tokens over ${calls} calls (${perCall.toFixed(0)}/call) ` +
			`at $${price}/M = $${((tokens / 1e6) * price).toFixed(4)} for this run; ` +
			`$${((perCall / 1e6) * price * 1000).toFixed(3)} per 1000 publishes.\n`,
	);
}

// ─── Main ───────────────────────────────────────────────────────────────────

function printHelp(): void {
	process.stdout.write(
		[
			"eval-guide-classifier — set the Clef thresholds for the guide publish gate",
			"",
			"Usage:",
			"  npm run eval:guides -- [flags]",
			"",
			"Flags:",
			"  --dry-run          Print the corpus table and the request. No API call,",
			"                     no credentials.",
			"  --model <variant>  clef (default) or clef-flash.",
			"  --limit <n>        Only the first n files, sorted by filename. Use 1 or 2",
			"                     to check the call shape before the full run.",
			"  --repeat <n>       Classify every file n times and keep, per question, the",
			"                     draw least favourable to the threshold. With n > 1 the",
			"                     margin is the movement measured. Costs n x the run.",
			"                     Default: 1.",
			"  --json             Emit the whole result as JSON instead of tables.",
			"  --help             This.",
			"",
			`Corpus: ${CORPUS_DIR.replace(REPO_ROOT + "/", "")} (gitignored; see its README).`,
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
	const dryRun = flags["dry-run"] === true;
	const asJson = flags.json === true;
	const limit = flagPositiveInt(flags, "limit") ?? null;
	let repeats = 1;
	if (flags.repeat !== undefined) {
		repeats = flagInt(flags, "repeat", 0);
		if (repeats <= 0) throw new Error("--repeat takes a positive integer");
	}
	const model = flagString(flags, "model") ?? "clef";
	if (!isClefVariant(model)) {
		throw new Error(`--model must be clef or clef-flash (got ${model})`);
	}

	const files = await loadCorpus(limit);
	if (files.length === 0) {
		throw new Error(
			`no corpus files in ${CORPUS_DIR}. The corpus is gitignored and a fresh ` +
				`clone starts empty — see its README.`,
		);
	}
	if (!asJson) printCorpusTable(files);

	if (dryRun) {
		if (asJson) {
			printJson({
				dryRun: true,
				request: { context: CONTEXT, questions: QUESTIONS },
				corpus: files.map(({ text, ...rest }) => ({
					...rest,
					chars: text.length,
				})),
			});
		} else {
			process.stdout.write(
				`\n${bold("Request")}\n  ${dim(`model ${model}; ${TEXT_QUESTION_IDS.length} questions: ${TEXT_QUESTION_IDS.join(", ")}`)}\n`,
			);
		}
		return;
	}

	const credentials = workersAiCredentials("print the corpus table");
	const observations = new Map<string, Observation[]>();
	for (let pass = 1; pass <= repeats; pass++) {
		for (const [idx, file] of files.entries()) {
			const of = repeats > 1 ? ` pass ${pass}/${repeats}` : "";
			info(`${model}${of} ${idx + 1}/${files.length} ${file.name}`);
			const result = await classify(model, file, credentials);
			const list = observations.get(file.name) ?? [];
			list.push(readGuideAnswers(result, `${model} ${file.name}`));
			observations.set(file.name, list);
		}
	}
	const rows = files.map((f) =>
		buildRow(f, observations.get(f.name) as Observation[]),
	);
	const thresholds = TEXT_QUESTION_IDS.map((id) => deriveThreshold(id, rows));
	const failAt = failAtOf(thresholds);

	if (asJson) {
		printJson({
			model,
			repeats,
			request: { context: CONTEXT, questions: QUESTIONS },
			rows,
			thresholds,
			failAt,
		});
		return;
	}
	printRows(model, rows, failAt);
	printThresholds(thresholds, repeats);
	if (failAt) printOutcomes(rows, failAt);
	printDilute(rows, failAt);
	printCost(model, rows);
}

await main();
