// The Explore ask path (issue #380): a question in plain language, translated
// by a Workers AI model into a selection.
//
// The model never writes SQL. It answers through one tool whose parameters are
// a selection or an "unsupported" reply with related selections, and every
// selection passes through parseSelection exactly as a hand-built URL does.
// Then two checks that parseSelection does not make run here:
//
//   * Every enum value must be in its vocabulary's list. parseSelection takes
//     any token, because a token that names nothing selects nothing. The
//     builder never sends one, but a model can (UNIT_BALLISTAE for
//     UNIT_BALLISTA), and the reader would take "No games match" for the
//     answer.
//   * Player and tournament names are matched against the served rosters in
//     code. The rosters are not in the first prompt. A retry carries the
//     candidate names that a failed match listed.
//
// This module is the one copy of the request. The eval
// (scripts/eval-query-ask.ts) imports the prompt, the tool and the checks from
// here, so the model and effort it picked were picked against what production
// sends. Editing the prompt or the tool means re-running it.
//
// No Worker bindings are touched here. The endpoint (handlers.ts) and the eval
// each pass the model call and the roster reads in as functions.

import { VOCABULARY_ROSTERS } from "../../../src/lib/query/vocabulary-rosters";
import { LAW_CLASSES, LAW_TO_CLASS } from "../generated/law-classes";
import {
	DEFAULT_ROWS,
	MAX_DIMENSIONS,
	MAX_FILTERS,
	MAX_FILTER_VALUES,
	MAX_ROWS,
	SOURCES,
	filterByKey,
	sourceByKey,
	type CatalogDimension,
	type CatalogFilter,
	type CatalogMeasure,
	type CatalogRosterOption,
	type FilterOp,
	type MeasureUnit,
	type QuerySource,
} from "./catalog";
import type { AiPrices, AiUsage } from "../ai-usage";
import { logError } from "../log";
import {
	SORTS,
	canonicalSelection,
	parseSelection,
	type QuerySelection,
} from "./select";

// ---------- Model ----------

// The two models the eval compared (issue #380). Both are Cloudflare-hosted
// with zero data retention, which matters because a question can name other
// players.
export const ASK_MODELS = {
	flash: "@cf/deepseek-ai/deepseek-v4.1-flash-1214",
	pro: "@cf/deepseek-ai/deepseek-v4-pro-0813",
} as const;

// USD per million tokens, from the Workers AI pricing page
// (developers.cloudflare.com/workers-ai/platform/pricing/), read 2026-11-17.
// Cached input is the share of input the prompt-prefix cache served, which a
// reply reports as prompt_tokens_details.cached_tokens. The AI ledger
// (cloud/src/ai-usage.ts) charges the shipped model's tokens at these prices,
// and the eval prices both models from them.
export const ASK_MODEL_PRICES: Record<keyof typeof ASK_MODELS, AiPrices> = {
	flash: { input: 0.3, cachedInput: 0.006, output: 1.2 },
	pro: { input: 1.32, cachedInput: 0.044, output: 3.96 },
};

// The levels both models accept. The installed workers-types also lists them.
export type ReasoningEffort = "none" | "low" | "high" | "max";
export const REASONING_EFFORTS: readonly ReasoningEffort[] = [
	"none",
	"low",
	"high",
	"max",
];

// THE SHIPPED MODEL AND EFFORT, picked by `npm run eval:ask`. No reasoning keeps
// cost and latency down.
//
// Typed `string` rather than as one of ASK_MODELS' literals, so the AI binding
// takes its unknown-model overload. The installed workers-types knows the Pro
// model's input type and not the Flash one's.
const SHIPPED_MODEL: keyof typeof ASK_MODELS = "flash";
export const ASK_MODEL: string = ASK_MODELS[SHIPPED_MODEL];
export const ASK_PRICES: AiPrices = ASK_MODEL_PRICES[SHIPPED_MODEL];
export const ASK_REASONING_EFFORT: ReasoningEffort = "none";

// THE SHIPPED TEMPERATURE. 0 makes a repeated question tend to get the same
// selection, though not always. The answer cache (ask-cache.ts) relies on that:
// a stored answer is the one a fresh call would most likely give.
export const ASK_TEMPERATURE = 0;

// The cap on one call's output, reasoning included. It bounds what one call
// can cost, which the monthly budget's reservation is derived from
// (ask-usage.ts). A normal reply is far below it, so the cap only stops a
// runaway one.
export const ASK_MAX_OUTPUT_TOKENS = 2048;

// Sent as `x-session-affinity`. Every request shares the system prompt, so one
// affinity key for all of them is what gives the prefix cache a chance to hit.
export const ASK_SESSION_AFFINITY = "explore-ask";

export const ASK_TOOL_NAME = "answer";

// ---------- The off switch ----------

// The SESSIONS_KV key that switches asking off on every surface that takes a
// question, such as the Discord bot's /per-ankh ask (checkAsk, handlers.ts). A
// missing key means on and a present key means off, whatever its value. A KV
// key rather than a var, because a var overridden with `wrangler secret put`
// reverts on the next deploy, and an unrelated deploy would turn the feature
// back on during an incident. `./per-ankh admin ask` writes this key and no
// other.
export const ASK_DISABLED_KEY = "query_ask:disabled";

// ---------- The tool ----------

const ALL_DIMENSION_KEYS = uniqueKeys(SOURCES.flatMap((s) => s.dimensions));
const ALL_MEASURE_KEYS = uniqueKeys(SOURCES.flatMap((s) => s.measures));
const ALL_FILTER_KEYS = uniqueKeys(SOURCES.flatMap((s) => s.filters));
const FILTER_OPS: readonly FilterOp[] = ["in", "not_in", "all", "gte", "lte"];

function uniqueKeys(entries: readonly { key: string }[]): string[] {
	return [...new Set(entries.map((e) => e.key))];
}

// How many related selections an "unsupported" reply can carry.
const MAX_SUGGESTIONS = 3;

// Subjects no source records. The prompt and the tool both name them, because
// the model ignored the rule against suggestions when only the prompt had it.
const UNRECORDED_SUBJECTS =
	"religions, trades, character deaths, battles or rebels";

// The schema of `filters` and of `share`, whose items are the same.
const FILTER_LIST = {
	type: "array",
	maxItems: MAX_FILTERS,
	items: {
		type: "object",
		properties: {
			key: { type: "string", enum: ALL_FILTER_KEYS },
			op: { type: "string", enum: FILTER_OPS },
			values: {
				type: "array",
				items: { type: "string" },
				maxItems: MAX_FILTER_VALUES,
			},
		},
		required: ["key", "op", "values"],
	},
} as const;

const SELECTION_PROPERTIES = {
	source: {
		type: "string",
		enum: SOURCES.map((s) => s.key),
	},
	measure: { type: "string", enum: ALL_MEASURE_KEYS },
	dimensions: {
		type: "array",
		items: { type: "string", enum: ALL_DIMENSION_KEYS },
		maxItems: MAX_DIMENSIONS,
	},
	share: FILTER_LIST,
	of_total: { type: "boolean" },
	filters: FILTER_LIST,
	sort: { type: "string", enum: SORTS },
	limit: { type: "integer", minimum: 1, maximum: MAX_ROWS },
} as const;

// One tool, called with tool_choice "required". Flat rather than a oneOf of
// two shapes: `kind` says which half is filled in. The enums narrow what the
// model can write, and they are a hint and not a check. Workers AI does not
// guarantee that a reply conforms to the schema, so parseSelection and the
// checks below run on every reply.
export const ASK_TOOL = {
	type: "function",
	function: {
		name: ASK_TOOL_NAME,
		description:
			"Answer the question with one selection, or say that no selection can express it.",
		parameters: {
			type: "object",
			properties: {
				kind: {
					type: "string",
					enum: ["selection", "unsupported"],
					description:
						"'selection' when a selection answers the whole question. 'unsupported' when it cannot.",
				},
				reason: {
					type: "string",
					description:
						"Only for 'unsupported'. One sentence, written for a player, naming the part of the question that can't be answered.",
				},
				...SELECTION_PROPERTIES,
				suggestions: {
					type: "array",
					description: `Only for 'unsupported'. Related selections that can be answered, the closest first. Must be [] when the question is about something no source records, such as ${UNRECORDED_SUBJECTS}.`,
					maxItems: MAX_SUGGESTIONS,
					items: {
						type: "object",
						properties: SELECTION_PROPERTIES,
						required: ["source", "measure"],
					},
				},
			},
			required: ["kind"],
		},
	},
} as const;

// ---------- The system prompt ----------

const UNIT_NOTES: Record<MeasureUnit, string> = {
	match: "counts each match once, even when both players uploaded it",
	save: "one uploaded save file",
	seat: "one player in one match",
	event: "one row of the source",
};

function filterValueNote(f: CatalogFilter): string {
	switch (f.type) {
		case "enum":
		case "game_mode":
		case "tournament_phase":
			return `IDs from list ${f.vocabulary}`;
		case "identity":
			return "a player's name as the question writes it";
		case "tournament":
			return "a tournament's name as the question writes it";
		case "boolean":
			return "1 for yes, 0 for no";
		case "date":
			return "a date, YYYY-MM-DD";
		case "number":
			return "a number";
		case "text":
			return "text";
	}
}

function dimensionNote(d: CatalogDimension): string {
	return d.vocabulary && VOCABULARY_ROSTERS[d.vocabulary]
		? `${d.label}; values from list ${d.vocabulary}`
		: d.label;
}

function measureNote(m: CatalogMeasure): string {
	const how = m.agg
		? `${m.agg.fn.toLowerCase()}; `
		: m.share
			? "takes share conditions; "
			: "";
	return `${m.label} (${how}unit: ${m.unit}, ${UNIT_NOTES[m.unit]})`;
}

// One line per key, written once even though most keys are reachable from
// several sources. Two entries that share a key and describe different things
// would make the glossary wrong, so that throws at module load.
function glossary<T extends { key: string }>(
	entries: readonly T[],
	note: (entry: T) => string,
): string[] {
	const byKey = new Map<string, string>();
	for (const entry of entries) {
		const line = note(entry);
		const seen = byKey.get(entry.key);
		if (seen !== undefined && seen !== line) {
			throw new Error(
				`ask prompt: key '${entry.key}' has two definitions: '${seen}' and '${line}'`,
			);
		}
		byKey.set(entry.key, line);
	}
	return [...byKey].map(([key, line]) => `- ${key}: ${line}`);
}

function sourceBlock(s: QuerySource): string {
	return [
		`### ${s.key}: ${s.label}`,
		`Measures: ${s.measures.map((m) => m.key).join(", ")}`,
		`Dimensions: ${s.dimensions.map((d) => d.key).join(", ")}`,
		`Filters: ${s.filters.map((f) => `${f.key} [${f.ops.join(" ")}]`).join(", ")}`,
	].join("\n");
}

// A law is unlocked by its law class's tech: Player.canStartLaw
// (Player.cs:21557) refuses it while Player.needsTechPrereqForLaw
// (Player.cs:21546) is true. The succession laws have no tech.
function valueNote(vocabulary: string, value: string): string {
	if (vocabulary !== "law") return "";
	const tech = LAW_CLASSES[LAW_TO_CLASS[value]]?.techPrereq;
	return tech != null ? ` (unlocked by ${tech})` : "";
}

function vocabularyBlock(name: string): string {
	const roster = VOCABULARY_ROSTERS[name];
	return [
		`### ${name}`,
		...roster.options.map(
			(value) => `${value} = ${roster.label(value)}${valueNote(name, value)}`,
		),
	].join("\n");
}

// The vocabularies some catalog entry names, in the order they first appear.
// `player` and `tournament` are served from D1 and matched by name in code, so
// they never reach this list.
const PROMPT_VOCABULARIES = [
	...new Set(
		SOURCES.flatMap((s) => [
			...s.dimensions.map((d) => d.vocabulary),
			...s.filters.map((f) => f.vocabulary),
		]),
	),
].filter((name): name is string => name != null && name in VOCABULARY_ROSTERS);

// The sources that list no `seats` measure.
const SEATLESS_SOURCES = SOURCES.filter((s) => !s.joinsPlayer)
	.map((s) => `\`${s.key}\``)
	.join(" and ");

// Built once per isolate. It does not change between requests, and the
// question goes in the user message, so every request shares this prefix.
export const ASK_SYSTEM_PROMPT = [
	"You translate a question about Old World games into a selection for the Explore page of Per-Ankh. Old World is a turn-based strategy game. Per-Ankh holds the games players upload, and Explore answers a selection by aggregating over the public ones.",
	"",
	`Answer by calling the \`${ASK_TOOL_NAME}\` tool once.`,
	"",
	"## A selection",
	"",
	"- source: one source key. A source is the table whose rows the measure aggregates.",
	"- measure: one measure key that the source lists. It is the number in each result row.",
	`- dimensions: up to ${MAX_DIMENSIONS} dimension keys that the source lists. Each result row is one combination of their values. With no dimensions the answer is one number.`,
	`- filters: up to ${MAX_FILTERS} filters that the source lists. A filter is a key, an operator and values. "in" keeps rows whose value is one of the values. "not_in" drops them. "all" keeps players who have every one of the values, and only the filters that list it take it. "gte" and "lte" take exactly one value and bound a number or a date from below or above. A key can appear once per operator, so a range is two filters.`,
	"- share: conditions in the form filters have, for the `seat_share` and `match_share` measures only. Both measures need at least one, and no other measure takes any. A share condition chooses what counts toward the percentage. A filter chooses what is counted at all, so a condition never goes in filters too.",
	"- of_total: true adds each row's percentage of all the rows' total beside the measure. It needs a dimension, and a measure that counts or sums. Averages, minimums, maximums, `win_rate`, `seat_share` and `match_share` don't take it.",
	`- sort: "measure_desc" (largest first, the default), "measure_asc" (smallest first), or "dimension_asc" (by the dimension values; needs a dimension).`,
	`- limit: how many rows to return, 1 to ${MAX_ROWS}. The default is ${DEFAULT_ROWS}.`,
	"",
	"## Rules",
	"",
	"- Use only keys that the chosen source lists. Never invent a key.",
	"- A filter whose values come from a list takes IDs from that list, written exactly as the list writes them. Match the words in the question to the display name after the `=`.",
	"- A `player` filter takes a player's name as the question writes it. A `tournament` filter takes a tournament's name as the question writes it. The server looks the names up. Never invent an ID for either.",
	"- When the question names a player or a tournament, the selection filters on that name. Grouping by `player` does not replace the filter: without it the answer covers every player.",
	"- `player` is a person's Per-Ankh account. A question about who did something groups by the `player` dimension. Use `player_name`, the name typed into the save file, only when the question asks for that name.",
	"- `duel_opponent` is the account on the other side of a duel played over the network: two players, both human. A question about two named players facing each other filters `player` to one of them and `duel_opponent` to the other, and groups by neither. A question about who has played, beaten or lost to one named player filters `duel_opponent` to that player and groups by `player`, and for who beat them or lost to them it uses the `matches` measure and also filters `is_winner` to 1 or 0. A question about players meeting in a free-for-all, as teammates, or at one machine (hotseat or LAN) cannot be expressed.",
	"- Boolean values are 1 or 0. Dates are YYYY-MM-DD. The user message gives today's date for questions about recent games.",
	"- Choose the source whose rows are the things the question counts or measures, then the measure on it.",
	"- A question asking for the most or the top uses the default sort. One asking for the least or the fewest uses measure_asc. Leave limit unset unless the question asks for a number of results, such as a top 5. A question about who did the most leaves it unset too, so that a tie for first is visible.",
	`- A question that asks for a list of games, or which games something happened in, groups by \`game\`, which gives one row per match. Its measure is \`seats\` on every source that lists \`seats\`, such as \`player_summaries\` and \`tech_events\`. It is \`matches\` only on ${SEATLESS_SOURCES}. It is never a count of techs, laws or wonders. A question that asks how many games does not group by \`game\`.`,
	'- A selection that groups by `game` on a source that lists the `is_human` filter always has the filter `is_human` in 1, also when the question says "a player". Only a question about AI players has `is_human` in 0 there instead.',
	'- A selection that does not group by `game` leaves `is_human` out, also when the question says "players", unless the question itself says AI or human.',
	"- The `wins` measure already counts only matches won. Never add an `is_winner` filter to it.",
	"- A question about the units a player had, owned or had left at the end of a game uses `player_units_at_end`. A question about the units a player built, trained or produced uses `player_units_produced`, which also counts units that later died.",
	"- A player choosing or picking a law is that player adopting it, so a question that names a player and one law asks how many times they adopted it, and groups by nothing.",
	"- How often a player chooses one law over another names two laws. It is `adoptions` by `law`, filtered to the player and to both laws, with of_total.",
	'- A player unlocks a law by researching the tech that its entry in the law list names. A question about who unlocked one law uses `tech_events` and filters `tech` to that tech. A question that names two or more unlocked laws uses `player_summaries` and filters `researched_tech` with "all" to the tech of each law, also when it asks for a list of games. A question about who adopted a law uses `law_events`.',
	'- The `adopted_law`, `researched_tech` and `built_wonder` filters keep players by everything they did in one game. A question that names two or more laws, techs or wonders together, about players or about games, uses the matching filter with "all" on `player_summaries`. The `law`, `tech` and `wonder` filters test one event at a time, so listing two values there keeps players who have either. A question about players who never adopted a law, never researched a tech or never built a wonder uses the matching filter with "not_in".',
	"- The `tournament_phase` filter with both `swiss` and `championship` selects every tournament match. A question about tournament matches in general, naming no tournament, uses it. The `championship` phase is the playoffs.",
	"- A selection has one measure. A win rate is the `win_rate` measure, a percentage of matches played.",
	'- A percentage of matches that meet one condition is a share measure: `match_share` for matches, `seat_share` for the matches players played. "What percentage of duels end in conquest?" is `match_share` on `games` with share `victory_type` in VICTORY_CONQUEST and filter `game_mode` in duel.',
	'- A percentage of a total that is split across groups is a count or a sum grouped by them, with of_total. "What share of all wins went to each nation?" is `wins` by `nation` with of_total.',
	"- Any other ratio of two measures cannot be expressed. Only for a question that asks for a percentage or a share, the reason says that Explore can't work out that percentage.",
	"- The number of matches or family rows with a family class, divided by the number of games, can be expressed: it is `seat_share` on source `player_summaries` with share `families` in that class. The source `player_family_cities` and its `family_class` filter are only for questions about cities. It has no rows for some matches, so a share on it is wrong.",
	"- A question that compares one measure across groups groups by every dimension it compares, and the player reads the rows against each other. Whether turn style changes the first-move advantage is `win_rate` by `turn_order` and `turn_style`. Every group has to be one a dimension records. A simultaneous opening is the Simultaneous Turns setting, which is not a turn style and which no dimension records, so a question about it cannot be expressed.",
	"- Measures aggregate rows and know nothing of their order within a game, so a question about what came first, last or next in each game (the first tech each player researched) cannot be expressed. A turn filter is not a substitute. This does not cover a turn bound on one kind of event that a source records with its turn, such as a tech, a law, a wonder, a leader's accession or a mercenary offer: players who researched Steel before turn 40 are `tech_events` filtered by `tech` and by `tech_turn` lte 39.",
	`- If no selection expresses the whole question, call the tool with kind "unsupported" and a reason. Never answer a wider or different question instead. A wider answer looks like the right answer and is worse than no answer.`,
	"- The reason is one short sentence, at most 20 words, that a player reads. Say what can't be answered in the question's own words, and stop there: don't explain how the data works. Never mention selections, sources, measures, dimensions, filters, rows, counts or keys. Call a player by name, never he or she.",
	`- With kind "unsupported", also give up to ${MAX_SUGGESTIONS} \`suggestions\`: selections that answer a related question, the closest first. The player chooses whether to open one. Keep the names, laws, units and other things the question mentions. A suggestion has to be about the same subject as the question: for a question about religions, techs are a different subject. Every rule above for a selection applies to a suggestion. Give no suggestions when no selection is about that subject. Explore has no record of ${UNRECORDED_SUBJECTS}, so a question about one of them gets no suggestions.`,
	"",
	"## Sources",
	"",
	...SOURCES.flatMap((s) => [sourceBlock(s), ""]),
	"## Measures",
	"",
	...glossary(
		SOURCES.flatMap((s) => s.measures),
		measureNote,
	),
	"",
	"## Dimensions",
	"",
	...glossary(
		SOURCES.flatMap((s) => s.dimensions),
		dimensionNote,
	),
	"",
	"## Filters",
	"",
	...glossary(
		SOURCES.flatMap((s) => s.filters),
		(f) => `${f.label}; values: ${filterValueNote(f)}`,
	),
	"",
	"## Lists",
	"",
	...PROMPT_VOCABULARIES.flatMap((name) => [vocabularyBlock(name), ""]),
]
	.join("\n")
	.trimEnd();

// ---------- The request ----------

export interface AskToolCall {
	id: string;
	type: "function";
	function: { name: string; arguments: string };
}

export type AskMessage =
	| { role: "system" | "user"; content: string }
	| { role: "assistant"; content: string | null; tool_calls?: AskToolCall[] }
	| { role: "tool"; tool_call_id: string; content: string };

// A plain object type rather than an interface: the AI binding's unknown-model
// overload takes Record<string, unknown>, which an interface does not satisfy.
export type AskModelInputs = {
	messages: AskMessage[];
	tools: (typeof ASK_TOOL)[];
	tool_choice: "required";
	reasoning_effort: ReasoningEffort;
	max_tokens: number;
	// The model pages list `store` ("Whether to store the output for model
	// distillation / evals") with no default, so it is sent explicitly.
	store: false;
	// ASK_TEMPERATURE, except where the eval leaves it out to compare against
	// the model's default.
	temperature?: number;
};

function askUserMessage(question: string, today: string): string {
	return `Today's date: ${today}\n\nQuestion: ${question}`;
}

// The conversation a question opens with. The answer cache hashes the request
// built from it, so it is built in one place.
export function askMessages(question: string, today: string): AskMessage[] {
	return [
		{ role: "system", content: ASK_SYSTEM_PROMPT },
		{ role: "user", content: askUserMessage(question, today) },
	];
}

export function buildAskInputs(
	messages: AskMessage[],
	effort: ReasoningEffort,
	temperature: number | null,
): AskModelInputs {
	return {
		messages,
		tools: [ASK_TOOL],
		tool_choice: "required",
		reasoning_effort: effort,
		max_tokens: ASK_MAX_OUTPUT_TOKENS,
		store: false,
		...(temperature != null ? { temperature } : {}),
	};
}

// ---------- The reply ----------

export type ModelReply = {
	usage: AiUsage;
	// The tool call, when the model made one. Absent when it answered in text,
	// which tool_choice "required" asks it not to do and does not prevent.
	call: AskToolCall | null;
	content: string | null;
};

function asRecord(value: unknown): Record<string, unknown> | null {
	return value != null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function readUsage(raw: unknown): AiUsage {
	const usage = asRecord(raw);
	const details = asRecord(usage?.prompt_tokens_details);
	const num = (v: unknown): number => (typeof v === "number" ? v : 0);
	return {
		inputTokens: num(usage?.prompt_tokens),
		cachedInputTokens: num(details?.cached_tokens),
		outputTokens: num(usage?.completion_tokens),
	};
}

/**
 * Read one chat-completions reply. Throws when the reply is not that shape at
 * all, which the endpoint answers as the model being unavailable. A reply that
 * is the right shape but holds no usable tool call is not a throw: it is a
 * failed check, and the caller retries it.
 */
export function readModelReply(result: unknown): ModelReply {
	const reply = asRecord(result);
	const choices = reply?.choices;
	if (!Array.isArray(choices) || choices.length === 0) {
		throw new Error("ask: the model reply carried no choices");
	}
	const message = asRecord(asRecord(choices[0])?.message);
	if (!message) throw new Error("ask: the model reply carried no message");
	const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
	const first = asRecord(calls[0]);
	const fn = asRecord(first?.function);
	const call: AskToolCall | null =
		fn && typeof fn.name === "string" && typeof fn.arguments === "string"
			? {
					id: typeof first?.id === "string" ? first.id : "call_0",
					type: "function",
					function: { name: fn.name, arguments: fn.arguments },
				}
			: null;
	return {
		usage: readUsage(reply?.usage),
		call,
		content: typeof message.content === "string" ? message.content : null,
	};
}

interface FilterAnswer {
	key: string;
	op: string;
	values: string[];
}

export interface SelectionAnswer {
	kind: "selection";
	source: string;
	measure: string;
	dimensions: string[];
	share: FilterAnswer[];
	ofTotal: boolean;
	filters: FilterAnswer[];
	sort: string | null;
	limit: number | null;
}

// What the model's tool arguments say, after a shape check. The selections
// are still unchecked against the catalog.
export type AskAnswer =
	| { kind: "unsupported"; reason: string; suggestions: SelectionAnswer[] }
	| SelectionAnswer;

type Checked<T> = { ok: true; value: T } | { ok: false; message: string };

const isStringArray = (v: unknown): v is string[] =>
	Array.isArray(v) && v.every((x) => typeof x === "string");

export function readAnswer(argumentsJson: string): Checked<AskAnswer> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(argumentsJson);
	} catch {
		return { ok: false, message: "The tool arguments were not valid JSON" };
	}
	const args = asRecord(parsed);
	if (!args) {
		return { ok: false, message: "The tool arguments were not an object" };
	}
	if (args.kind === "unsupported") {
		const reason =
			typeof args.reason === "string" && args.reason.trim() !== ""
				? args.reason.trim()
				: "The question asks for something Explore cannot express.";
		// A suggestion of the wrong shape is dropped. The refusal stands without
		// it.
		const suggestions = Array.isArray(args.suggestions)
			? args.suggestions.slice(0, MAX_SUGGESTIONS).flatMap((raw) => {
					const suggestion = asRecord(raw);
					const read = suggestion ? readSelection(suggestion) : null;
					return read?.ok ? [read.value] : [];
				})
			: [];
		return { ok: true, value: { kind: "unsupported", reason, suggestions } };
	}
	if (args.kind !== "selection") {
		return {
			ok: false,
			message: "'kind' must be 'selection' or 'unsupported'",
		};
	}
	return readSelection(args);
}

function readFilters(
	raw: unknown,
	name: "filters" | "share",
): Checked<FilterAnswer[]> {
	const list = raw ?? [];
	if (!Array.isArray(list)) {
		return { ok: false, message: `'${name}' must be a list` };
	}
	const filters: FilterAnswer[] = [];
	for (const item of list) {
		const f = asRecord(item);
		if (
			!f ||
			typeof f.key !== "string" ||
			typeof f.op !== "string" ||
			!isStringArray(f.values)
		) {
			return {
				ok: false,
				message: `Each item of '${name}' needs a 'key', an 'op' and a list of 'values'`,
			};
		}
		filters.push({ key: f.key, op: f.op, values: f.values });
	}
	return { ok: true, value: filters };
}

function readSelection(
	args: Record<string, unknown>,
): Checked<SelectionAnswer> {
	if (typeof args.source !== "string") {
		return { ok: false, message: "Missing 'source'" };
	}
	if (typeof args.measure !== "string") {
		return { ok: false, message: "Missing 'measure'" };
	}
	const dimensions = args.dimensions ?? [];
	if (!isStringArray(dimensions)) {
		return { ok: false, message: "'dimensions' must be a list of keys" };
	}
	const share = readFilters(args.share, "share");
	if (!share.ok) return share;
	const filters = readFilters(args.filters, "filters");
	if (!filters.ok) return filters;
	const ofTotal = args.of_total ?? false;
	if (typeof ofTotal !== "boolean") {
		return { ok: false, message: "'of_total' must be true or false" };
	}
	const sort = args.sort == null ? null : String(args.sort);
	const limit =
		args.limit == null
			? null
			: typeof args.limit === "number"
				? args.limit
				: Number.NaN;
	return {
		ok: true,
		value: {
			kind: "selection",
			source: args.source,
			measure: args.measure,
			dimensions,
			share: share.value,
			ofTotal,
			filters: filters.value,
			sort,
			limit,
		},
	};
}

// ---------- Name matching ----------

// Case and runs of whitespace folded. Names are matched on it, and the answer
// cache keys a question on it.
export const normalizeText = (s: string): string =>
	s.trim().replace(/\s+/g, " ").toLocaleLowerCase();

// How many candidate names an ambiguity message lists before it stops.
const MAX_CANDIDATES_NAMED = 5;

/**
 * The roster entry a typed name means, or why there is none.
 *
 * An exact match on the display name wins, ignoring case and spacing. Failing
 * that, a name that is part of exactly one roster name matches it, so
 * "Spring Cup" finds "Per-Ankh Spring Cup 2026". Two exact matches are refused
 * rather than picked between: two accounts can share a display name, and
 * crediting the wrong one answers a question about somebody else.
 */
export function matchRosterName(
	roster: readonly CatalogRosterOption[],
	typed: string,
	noun: "player" | "tournament",
): Checked<string> {
	const want = normalizeText(typed);
	if (want === "") return { ok: false, message: `An empty ${noun} name` };
	const exact = roster.filter((o) => normalizeText(o.label) === want);
	const hits =
		exact.length > 0
			? exact
			: roster.filter((o) => normalizeText(o.label).includes(want));
	if (hits.length === 1) return { ok: true, value: hits[0].value };
	if (hits.length === 0) {
		return { ok: false, message: `No ${noun} matches "${typed}"` };
	}
	const named = hits
		.slice(0, MAX_CANDIDATES_NAMED)
		.map((o) => o.label)
		.join(", ");
	const more = hits.length > MAX_CANDIDATES_NAMED ? ", …" : "";
	return {
		ok: false,
		message: `"${typed}" matches more than one ${noun}: ${named}${more}`,
	};
}

// ---------- The checks ----------

export type RosterVocabulary = "player" | "tournament";

export type RosterLoader = (
	vocabulary: RosterVocabulary,
) => Promise<readonly CatalogRosterOption[]>;

export function rosterVocabulary(f: CatalogFilter): RosterVocabulary | null {
	if (f.type === "identity") return "player";
	if (f.type === "tournament") return "tournament";
	return null;
}

// The two separators canonicalSelection writes. A value carrying either would
// split into two values, so it is refused here with the same reason the
// parser would give.
const FILTER_SEPARATOR = ":";
const VALUE_SEPARATOR = ",";

/**
 * Turn a model's selection into a checked one, or say what failed.
 *
 * The order matters for the messages. Names are resolved first, because a
 * player filter has to hold account IDs before parseSelection sees it. Then
 * parseSelection, which is the check every hand-built URL gets. Then the enum
 * lists, which only this path checks.
 */
export async function checkAnswer(
	answer: SelectionAnswer,
	loadRoster: RosterLoader,
): Promise<Checked<QuerySelection>> {
	const source = sourceByKey(answer.source);
	const rosters = new Map<RosterVocabulary, readonly CatalogRosterOption[]>();

	const params = new URLSearchParams();
	params.set("source", answer.source);
	if (answer.dimensions.length > 0) {
		params.set("dim", answer.dimensions.join(VALUE_SEPARATOR));
	}
	params.set("measure", answer.measure);
	const conditions = [
		...answer.share.map((f) => ["share", f] as const),
		...answer.filters.map((f) => ["f", f] as const),
	];
	for (const [name, f] of conditions) {
		const spec = source ? filterByKey(source, f.key) : null;
		const vocabulary = spec ? rosterVocabulary(spec) : null;
		let values = f.values;
		if (vocabulary) {
			let roster = rosters.get(vocabulary);
			if (!roster) {
				roster = await loadRoster(vocabulary);
				rosters.set(vocabulary, roster);
			}
			const ids: string[] = [];
			for (const typed of f.values) {
				const match = matchRosterName(roster, typed, vocabulary);
				if (!match.ok) return match;
				ids.push(match.value);
			}
			values = ids;
		}
		for (const value of values) {
			if (value.includes(FILTER_SEPARATOR) || value.includes(VALUE_SEPARATOR)) {
				return {
					ok: false,
					message: `A value for filter '${f.key}' contains ':' or ','`,
				};
			}
		}
		params.append(
			name,
			[f.key, f.op, values.join(VALUE_SEPARATOR)].join(FILTER_SEPARATOR),
		);
	}
	if (answer.ofTotal) params.set("of_total", "1");
	if (answer.sort !== null) params.set("sort", answer.sort);
	if (answer.limit !== null) params.set("limit", String(answer.limit));

	const parsed = parseSelection(params);
	if (!parsed.ok) return parsed;

	for (const f of [...parsed.selection.share, ...parsed.selection.filters]) {
		const spec = filterByKey(parsed.source, f.key);
		// The tournament phase is checked with the enums: its list is a
		// client-side roster too, and a phase it lacks would select nothing.
		if (spec?.type !== "enum" && spec?.type !== "tournament_phase") continue;
		const roster = spec.vocabulary
			? VOCABULARY_ROSTERS[spec.vocabulary]
			: undefined;
		if (!roster) {
			// Unreachable while every enum and phase filter names a vocabulary
			// the rosters module defines — pinned in ask.test.ts. Refused rather
			// than passed, because an unchecked value is the failure this check
			// exists for.
			return { ok: false, message: `Filter '${f.key}' has no list to check` };
		}
		const unknown = f.values.filter((v) => !roster.options.includes(v));
		if (unknown.length > 0) {
			return {
				ok: false,
				message: `Filter '${f.key}' names ${unknown.join(", ")}, which ${unknown.length === 1 ? "is" : "are"} not in list ${spec.vocabulary}`,
			};
		}
	}
	return { ok: true, value: parsed.selection };
}

// A checked selection and its canonical spelling.
export interface CheckedSelection {
	selection: QuerySelection;
	canonical: string;
}

/**
 * The suggestions that pass the checks an answer gets, each once. One that
 * fails is dropped with no retry. A roster read that throws drops its
 * suggestion too, because the refusal is a good reply without it.
 * `rosterFailed` reports that, so the answer cache does not store a list cut
 * short by an outage.
 */
async function checkSuggestions(
	suggestions: readonly SelectionAnswer[],
	loadRoster: RosterLoader,
): Promise<{ suggestions: CheckedSelection[]; rosterFailed: boolean }> {
	const byCanonical = new Map<string, CheckedSelection>();
	let rosterFailed = false;
	for (const suggestion of suggestions) {
		try {
			const checked = await checkAnswer(suggestion, loadRoster);
			if (!checked.ok) continue;
			const canonical = canonicalSelection(checked.value);
			byCanonical.set(canonical, { selection: checked.value, canonical });
		} catch (e) {
			rosterFailed = true;
			logError("query_ask_suggestion_check_failed", e);
		}
	}
	return { suggestions: [...byCanonical.values()], rosterFailed };
}

// ---------- One question ----------

export interface AskDeps {
	// One model call. Throws when the model is unavailable.
	callModel: (inputs: AskModelInputs) => Promise<unknown>;
	loadRoster: RosterLoader;
	// YYYY-MM-DD, for questions about recent games.
	today: string;
	effort?: ReasoningEffort;
	// Unset means ASK_TEMPERATURE. null sends no temperature, so the model's
	// default applies. The eval uses null to compare against the default.
	temperature?: number | null;
}

export type AskOutcome = {
	attempts: number;
	usage: AiUsage[];
	// The tool arguments of the last reply, verbatim. For the eval's report.
	lastArguments: string | null;
} & (
	| ({ kind: "selection" } & CheckedSelection)
	| {
			kind: "unsupported";
			reason: string;
			suggestions: CheckedSelection[];
			// A roster read threw, so a suggestion was dropped unchecked.
			rosterFailed: boolean;
	  }
	// Both attempts failed a check. `message` is the second failure's.
	| { kind: "failed"; message: string }
);

// The first call, and one retry that carries the failure's message. The
// monthly budget reserves this many calls for a question before it runs.
export const ASK_MAX_ATTEMPTS = 2;

/**
 * Translate one question. A failed check is retried once with its message; a
 * second failure, or an "unsupported" reply, is the outcome. A model call that
 * throws propagates.
 */
export async function askQuestion(
	question: string,
	deps: AskDeps,
): Promise<AskOutcome> {
	const effort = deps.effort ?? ASK_REASONING_EFFORT;
	const temperature =
		deps.temperature === undefined ? ASK_TEMPERATURE : deps.temperature;
	const messages = askMessages(question, deps.today);
	const usage: AiUsage[] = [];
	let lastArguments: string | null = null;
	let failure = "";

	for (let attempt = 1; attempt <= ASK_MAX_ATTEMPTS; attempt++) {
		const reply = readModelReply(
			await deps.callModel(buildAskInputs(messages, effort, temperature)),
		);
		usage.push(reply.usage);
		lastArguments = reply.call?.function.arguments ?? null;

		const checked = await checkReply(reply, deps.loadRoster);
		if (checked.ok) {
			const value = checked.value;
			if (value.kind === "unsupported") {
				return {
					kind: "unsupported",
					reason: value.reason,
					...(await checkSuggestions(value.suggestions, deps.loadRoster)),
					attempts: attempt,
					usage,
					lastArguments,
				};
			}
			return {
				kind: "selection",
				selection: value.selection,
				canonical: canonicalSelection(value.selection),
				attempts: attempt,
				usage,
				lastArguments,
			};
		}

		failure = checked.message;
		const retry = `That answer was refused: ${failure}. Call the ${ASK_TOOL_NAME} tool again with a corrected selection, or with kind "unsupported". A name the server could not match is not a reason to move it to player_name: answer "unsupported" unless the question misspelled a name you can correct.`;
		if (reply.call) {
			messages.push(
				{ role: "assistant", content: null, tool_calls: [reply.call] },
				{ role: "tool", tool_call_id: reply.call.id, content: retry },
			);
		} else {
			messages.push(
				{ role: "assistant", content: reply.content ?? "" },
				{ role: "user", content: retry },
			);
		}
	}
	return {
		kind: "failed",
		message: failure,
		attempts: ASK_MAX_ATTEMPTS,
		usage,
		lastArguments,
	};
}

async function checkReply(
	reply: ModelReply,
	loadRoster: RosterLoader,
): Promise<
	Checked<
		| Extract<AskAnswer, { kind: "unsupported" }>
		| { kind: "selection"; selection: QuerySelection }
	>
> {
	if (!reply.call || reply.call.function.name !== ASK_TOOL_NAME) {
		return {
			ok: false,
			message: `The reply did not call the ${ASK_TOOL_NAME} tool`,
		};
	}
	const answer = readAnswer(reply.call.function.arguments);
	if (!answer.ok) return answer;
	if (answer.value.kind === "unsupported") {
		return { ok: true, value: answer.value };
	}
	const checked = await checkAnswer(answer.value, loadRoster);
	if (!checked.ok) return checked;
	return {
		ok: true,
		value: { kind: "selection", selection: checked.value },
	};
}
