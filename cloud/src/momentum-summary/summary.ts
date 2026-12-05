// The momentum summary (issue #406): a one-line headline and up to five
// turning points for the momentum panel on a two-human game's Overview tab,
// written once by a Workers AI model and stored (store.ts).
//
// The turning points are the swing selector's legs (momentum-swings.ts). For
// each one the model reads which side was ahead at both ends, the two
// dimensions that moved most toward the side that gained, by the game's names,
// each side's numbers for them at both ends, and the panel's turn summary rows
// inside the leg (momentum-rows.ts), selected by the row rules below, as the
// turns' events.
// The input carries no percentages: the summary is about the game, not the
// chart. The model answers through one tool, and the checks below run on every
// reply before anything is stored. Causal wording is the one constraint code
// cannot check; it is a prompt rule, and the eval reads for it.
//
// This module is the one copy of the request. The eval
// (scripts/eval-momentum-summary.ts) imports the prompt, the tool, the input
// builder and the checks from here, so the model and effort it picks were
// picked against what production sends. Editing the prompt or the tool means
// re-running it, and bumping SUMMARY_PROMPT_VERSION.
//
// No Worker bindings are touched here. generate.ts passes the model call in.

import {
	ECO5,
	momentumCurve,
	yieldSeries,
	type MomentumInput,
	type MomentumPoint,
} from "../momentum";
import {
	battlesFor,
	logRowsFor,
	SUMMARY_ROW_KINDS,
	type SideLabels,
	type SummaryRow,
} from "../momentum-rows";
import {
	MAX_SWINGS,
	momentumSwings,
	type MomentumSwing,
} from "../momentum-swings";
import type { AiPrices, AiUsage } from "../ai-usage";
import {
	ASK_MODEL_PRICES,
	ASK_MODELS,
	readModelReply,
	type ModelReply,
	type ReasoningEffort,
} from "../query/ask";
import type { EventLog } from "../../../src/lib/types/EventLog";
import {
	formatEnum,
	nationName,
	playerLabels,
} from "../../../src/lib/utils/formatting";
import {
	winningSeats,
	type RosterSeat,
	type WinnerRecord,
} from "../../../src/lib/winning-team";

// ---------- Model ----------

// THE SHIPPED MODEL AND EFFORT, picked by `npm run eval:momentum-summary` over
// the 58 two-human games in test-data/saves/, one pass per configuration on
// 2026-12-04, at the model's default temperature:
//
//   model/effort   pass    mean $/game   median latency   slowest call
//   flash/none     57/58   0.00108       2.7 s            3.9 s
//   flash/low      55/58   0.00122       3.0 s            7.3 s
//
// Cost prices every input token as uncached. Flash at no reasoning passed the
// most games, for less and sooner. The candidates are the Explore ask's models
// (ASK_MODELS): Cloudflare-hosted with zero data retention, which this needs
// for the reason the ask does, since player names and event-log text go to the
// model. Pro could not be compared: Workers AI retired it on 2026-11-20.
//
// Typed `string` rather than as one of ASK_MODELS' literals, so the AI binding
// takes its unknown-model overload, as ASK_MODEL is.
const SHIPPED_MODEL: keyof typeof ASK_MODELS = "flash";
export const SUMMARY_MODEL: string = ASK_MODELS[SHIPPED_MODEL];
export const SUMMARY_PRICES: AiPrices = ASK_MODEL_PRICES[SHIPPED_MODEL];
export const SUMMARY_REASONING_EFFORT: ReasoningEffort = "none";

// The cap on one call's output, reasoning included. It bounds what one call
// can cost, which the reservation before the call is derived from
// (reservedUsage). A reply at the length limits below is a 200-character
// headline and five 400-character sentences, so the cap is what stops a
// runaway reply.
export const SUMMARY_MAX_OUTPUT_TOKENS = 2048;

// ctx.waitUntil work is cancelled 30 seconds after the response is sent, and
// the limit is shared by every waitUntil call of the request (Cloudflare
// Workers documentation, "Context"). GET /v1/games/:id already starts one, the
// blob-cache fill.
export const WAIT_UNTIL_LIMIT_MS = 30_000;

// How long the model call may run before the attempt is recorded as failed:
// what the limit leaves after the reads and the claim before the call and the
// write after it. In the eval of 2026-12-04, calls at the shipped model and
// effort took at most 3.9 s on the shipped prompt and 7.0 s over the day's
// five runs, so 20 s is about three times the slowest call seen.
export const SUMMARY_CALL_DEADLINE_MS = 20_000;

// Recorded on every row, so a later regeneration command can select on it.
// Bump on any edit to the prompt, the tool, the input or the checks.
export const SUMMARY_PROMPT_VERSION = 1;

// Sent as `x-session-affinity`. Every request shares the system prompt, so one
// key for all of them gives the prefix cache a chance to hit.
export const SUMMARY_SESSION_AFFINITY = "momentum-summary";

export const SUMMARY_TOOL_NAME = "summary";

// ---------- The off switch ----------

// The SESSIONS_KV key that switches generation off, as ASK_DISABLED_KEY does
// for the Explore ask. A missing key means on and a present key means off,
// whatever its value. Stored summaries are still served while it is off.
// `./per-ankh admin momentum-summary` writes this key and no other.
export const MOMENTUM_SUMMARY_DISABLED_KEY = "momentum_summary:disabled";

// ---------- Limits on the reply ----------

// Bounds on a runaway reply, not a length the summary aims for: the prompt
// names no length. Over Flash's 116 replies to the prompt that names none
// (eval of 2026-12-04), the longest headline was 165 characters and the
// longest sentence 386.
export const MAX_HEADLINE_CHARS = 200;
export const MAX_SENTENCE_CHARS = 400;

// ---------- The input ----------

// The blob fields the input is built from. The blob was validated at upload,
// so the caller casts the parsed JSON to this.
export interface SummaryBlob {
	player_roster?: (RosterSeat & {
		player_name: string;
		nation: string | null;
		is_human: boolean;
	})[];
	game_details?: { total_turns?: number };
	match_metadata?: { winner?: WinnerRecord | null };
	yield_history: MomentumInput["yieldHistory"];
	player_history: MomentumInput["playerHistory"];
	event_logs?: EventLog[];
}

export interface SummarySide {
	/** As the panel labels the side (playerLabels). */
	label: string;
	playerName: string;
	nation: string;
}

/** A turn summary row, at the scored turn the panel shows it under. */
export type LegRow = SummaryRow & { turn: number };

export interface SummaryLeg {
	swing: MomentumSwing;
	rows: LegRow[];
	/** Every scored point of the leg, both ends included, for the lead check. */
	points: { turn: number; p: number }[];
	/** The dimensions that moved the curve most toward the gainer, at most two. */
	topDims: string[];
	/** This leg's part of the user message. The number check reads it. */
	text: string;
}

export interface SummaryInput {
	a: SummarySide;
	b: SummarySide;
	finalTurn: number;
	/** Which side the save records as the winner; "other" is a third seat. */
	winner: "a" | "b" | "both" | "other" | null;
	legs: SummaryLeg[];
	/** The user message. */
	message: string;
}

// ---------- The row rules ----------

// The event-log rows a leg keeps after rules 1 and 2. Rule 4's cap: 55 of the
// 341 selected legs in test-data/saves/ have more (#406).
export const MAX_LEG_LOG_ROWS = 8;

/**
 * The turn summary rows inside a leg — the rows the panel shows at each scored
 * point after the leg's start, up to its end — by the row rules (#406):
 *
 *   1. Keep only event-log rows whose player is one of the two sides. A row
 *      with no player name is a third nation's or a group the parser merged
 *      across players (deriveEventLogs), and is dropped either way.
 *   2. Drop tech rows. Science is a model dimension, so the leg's numbers
 *      already carry it.
 *   3. Keep every battle row.
 *   4. Cap the remaining event-log rows at MAX_LEG_LOG_ROWS. Where a leg has
 *      more, keep the rows nearest its two largest single-turn moves.
 *
 * The panel's own four-row cap is per turn and stays in the panel.
 */
export function legRows(
	points: readonly MomentumPoint[],
	swing: MomentumSwing,
	labels: SideLabels,
	playerNames: readonly string[],
	eventLogs: readonly EventLog[],
): LegRow[] {
	const battles: LegRow[] = [];
	const logged: LegRow[] = [];
	const moves: { turn: number; move: number }[] = [];
	for (let i = swing.startIndex + 1; i <= swing.endIndex; i++) {
		const pt = points[i];
		const before = points[i - 1];
		const turn = pt.turn;
		moves.push({ turn, move: Math.abs(pt.p - before.p) });
		for (const row of battlesFor(pt, before, labels)) {
			battles.push({ ...row, turn });
		}
		for (const row of logRowsFor(pt, before, eventLogs)) {
			if (row.who == null || !playerNames.includes(row.who)) continue;
			if (row.kind === SUMMARY_ROW_KINDS.TECH_DISCOVERED) continue;
			logged.push({ ...row, turn });
		}
	}
	let kept = logged;
	if (logged.length > MAX_LEG_LOG_ROWS) {
		const largest = [...moves]
			.sort((x, y) => y.move - x.move)
			.slice(0, 2)
			.map((m) => m.turn);
		const distance = (row: LegRow): number =>
			Math.min(...largest.map((t) => Math.abs(row.turn - t)));
		// Stable sorts: equally near rows keep log order, and the kept ones go
		// back into it.
		const nearest = new Set(
			logged
				.map((row, i) => ({ i, d: distance(row) }))
				.sort((x, y) => x.d - y.d)
				.slice(0, MAX_LEG_LOG_ROWS)
				.map((r) => r.i),
		);
		kept = logged.filter((_, i) => nearest.has(i));
	}
	// The panel's order within a turn: battles, then logged rows.
	return [...battles, ...kept].sort((x, y) => x.turn - y.turn);
}

// ---------- Formatting the input ----------

// Each dimension's name in a check's refusal message.
const DIM_LABELS: Record<string, string> = {
	growth: "growth",
	orders: "orders",
	science: "science",
	eco: "eco",
	mil: "military",
};

// The ECO5 yields by the game's names (Money, Food, Iron, Stone, Wood).
const ECO_NAMES = ECO5.map((y) => formatEnum(y, "YIELD_"));

// What the input calls each dimension: the game's own names. Eco is the
// scorer's tally over the ECO5 yields, so it is named by them.
const DIM_NAMES: Record<string, string> = {
	growth: "Growth",
	orders: "Orders",
	science: "Science",
	eco: `${ECO_NAMES.slice(0, -1).join(", ")} and ${ECO_NAMES[ECO_NAMES.length - 1]} together`,
	mil: "military power",
};

// Each dimension's own number in `sa`/`sb`, and its decimals: growth, orders
// and science yield rates to one decimal, military power whole. Eco has no
// single number, so its yields' rates are shown instead.
const STATS: Record<string, { index: number; dp: number }> = {
	growth: { index: 0, dp: 1 },
	orders: { index: 1, dp: 1 },
	science: { index: 2, dp: 1 },
	mil: { index: 3, dp: 0 },
};

const fmtStat = (v: number, dp: number): string =>
	v.toLocaleString("en-US", {
		minimumFractionDigits: dp,
		maximumFractionDigits: dp,
	});

type YieldRates = ReturnType<typeof yieldSeries>;

// One side's numbers at a turn for `dims`, in their order.
function sideNumbers(
	label: string,
	dims: readonly string[],
	stats: readonly number[],
	yields: YieldRates,
	turn: number,
): string {
	const shown = dims.flatMap((dim) =>
		dim === "eco"
			? // An absent eco yield is no income, as the scorer reads it.
				ECO5.map(
					(y, k) =>
						`${ECO_NAMES[k]} ${fmtStat(yields.get(y)?.get(turn) ?? 0, 1)}`,
				)
			: [
					`${DIM_NAMES[dim]} ${fmtStat(stats[STATS[dim].index], STATS[dim].dp)}`,
				],
	);
	return `${label} ${shown.join(", ")}`;
}

// The dimensions ranked by their share of the move toward whoever gained,
// largest first. A dimension that worked against the move ranks last.
function rankedShares(
	swing: MomentumSwing,
	dims: readonly string[],
): { dim: string; v: number }[] {
	const toward = swing.pEnd >= swing.pStart ? 1 : -1;
	return dims
		.map((dim, j) => ({
			dim,
			v: Math.round(swing.share[j] * toward * 100) / 100 + 0,
		}))
		.sort((x, y) => y.v - x.v);
}

function rowLine(row: LegRow): string {
	const who = row.who ? `${row.who}: ` : "";
	return `- T${row.turn} ${row.kind}: ${who}${row.text}`;
}

function legText(
	n: number,
	leg: Omit<SummaryLeg, "text">,
	sides: { a: SummarySide; b: SummarySide; ya: YieldRates; yb: YieldRates },
	points: readonly MomentumPoint[],
): string {
	const s = leg.swing;
	const { a, b } = sides;
	// Ahead as the lead check reads it: side a at p ≥ 0.5.
	const ahead = (p: number): string => (p >= 0.5 ? a.label : b.label);
	const gainer = s.pEnd >= s.pStart ? a : b;
	// Numbers only for the two dimensions a sentence may name. Given all four,
	// the model quoted a third beside the two it named, in 30 of the 33 replies
	// the dimension check refused in the eval of 2026-12-04.
	const numbersLine = (pt: MomentumPoint): string =>
		`Numbers at T${pt.turn}: ${sideNumbers(a.label, leg.topDims, pt.sa, sides.ya, pt.turn)}; ${sideNumbers(b.label, leg.topDims, pt.sb, sides.yb, pt.turn)}.`;
	return [
		`## Turning point ${n}: T${s.startTurn} to T${s.endTurn}`,
		`Ahead at T${s.startTurn}: ${ahead(s.pStart)}. Ahead at T${s.endTurn}: ${ahead(s.pEnd)}. ${gainer.label} gained ground.`,
		`Largest changes toward ${gainer.label}: ${leg.topDims.map((d) => DIM_NAMES[d]).join(", then ")}.`,
		numbersLine(points[s.startIndex]),
		numbersLine(points[s.endIndex]),
		"Events in these turns:",
		...(leg.rows.length > 0 ? leg.rows.map(rowLine) : ["- none"]),
	].join("\n");
}

function winnerText(input: Pick<SummaryInput, "a" | "b" | "winner">): string {
	switch (input.winner) {
		case "a":
			return `${input.a.label} won.`;
		case "b":
			return `${input.b.label} won.`;
		case "both":
			return "Both sides won, on one team.";
		case "other":
			return "Another player won.";
		case null:
			return "The save records no winner.";
	}
}

function sideLine(name: "A" | "B", side: SummarySide): string {
	return `Side ${name}: ${side.label} (player ${side.playerName || "unnamed"}, playing ${side.nation})`;
}

/**
 * The model input for a game, or null when the Overview tab draws no curve
 * for it: anything but exactly two human players, or a curve the scorer
 * refuses. A known winner is not required.
 *
 * Side `a` is the lower-numbered human, as the stored momentum series orients
 * it (cloud/src/games.ts). Swapping the sides gives 1 − p and the same legs.
 */
export function summaryInputFromBlob(blob: SummaryBlob): SummaryInput | null {
	const roster = blob.player_roster ?? [];
	const humans = roster.filter((r) => r.is_human);
	const finalTurn = blob.game_details?.total_turns;
	if (humans.length !== 2 || finalTurn == null) return null;
	const [ha, hb] = humans;
	const momentumInput: MomentumInput = {
		a: ha.player_index,
		b: hb.player_index,
		finalTurn,
		yieldHistory: blob.yield_history,
		playerHistory: blob.player_history,
	};
	const curve = momentumCurve(momentumInput);
	if (!curve) return null;

	const labels = playerLabels(
		roster.map((r) => ({
			id: r.player_index,
			playerName: r.player_name,
			nation: r.nation,
		})),
	);
	const side = (h: (typeof roster)[number]): SummarySide => ({
		label: labels[roster.indexOf(h)],
		playerName: h.player_name,
		nation: nationName(h.nation),
	});
	const a = side(ha);
	const b = side(hb);
	const winners = winningSeats(blob.match_metadata?.winner, roster);
	const aWon = winners.has(ha.player_index);
	const bWon = winners.has(hb.player_index);
	const winner: SummaryInput["winner"] =
		aWon && bWon
			? "both"
			: aWon
				? "a"
				: bWon
					? "b"
					: winners.size > 0
						? "other"
						: null;

	// A row's player is matched on the save's player name, which is what the
	// row carries. Every side of the 58 two-human saves in test-data/saves/
	// has one; the empty names are single-player saves'.
	const playerNames = [ha.player_name, hb.player_name];
	const eventLogs = blob.event_logs ?? [];
	const sides = {
		a,
		b,
		ya: yieldSeries(momentumInput, ha.player_index),
		yb: yieldSeries(momentumInput, hb.player_index),
	};
	const legs = momentumSwings(curve).map((swing, i): SummaryLeg => {
		// Only the dimensions that moved the curve toward the side that gained.
		// Listed with them, one that contributed nothing or worked against the
		// move was named as a contributor, in 3 of the 33 replies the dimension
		// check refused in the eval of 2026-12-04.
		const contributing = rankedShares(swing, curve.dims).filter((r) => r.v > 0);
		const partial = {
			swing,
			rows: legRows(
				curve.points,
				swing,
				{ a: a.label, b: b.label },
				playerNames,
				eventLogs,
			),
			points: curve.points
				.slice(swing.startIndex, swing.endIndex + 1)
				.map((pt) => ({ turn: pt.turn, p: pt.p })),
			topDims: contributing.slice(0, 2).map((r) => r.dim),
		};
		return {
			...partial,
			text: legText(i + 1, partial, sides, curve.points),
		};
	});

	const base = { a, b, finalTurn, winner };
	const message = [
		sideLine("A", a),
		sideLine("B", b),
		`Final turn: T${finalTurn}. ${winnerText(base)}`,
		"",
		legs.length > 0
			? `The game has ${legs.length} turning point${legs.length === 1 ? "" : "s"}.`
			: "The game has no turning points: the balance between the two sides never shifted far. Write the headline only, and an empty list of points.",
		...legs.flatMap((leg) => ["", leg.text]),
	].join("\n");
	return { ...base, legs, message };
}

// ---------- The tool ----------

// One tool, called with tool_choice "required". The limits narrow what the
// model writes, and they are a hint and not a check: Workers AI does not
// guarantee that a reply conforms to the schema, so checkSummary runs on every
// reply.
export const SUMMARY_TOOL = {
	type: "function",
	function: {
		name: SUMMARY_TOOL_NAME,
		description:
			"Write the game's headline and one sentence for each turning point.",
		parameters: {
			type: "object",
			properties: {
				headline: {
					type: "string",
					maxLength: MAX_HEADLINE_CHARS,
					description: "One line on the shape of the whole game.",
				},
				points: {
					type: "array",
					maxItems: MAX_SWINGS,
					items: {
						type: "object",
						properties: {
							leg: {
								type: "integer",
								minimum: 1,
								maximum: MAX_SWINGS,
								description: "The turning point's number.",
							},
							sentence: { type: "string", maxLength: MAX_SENTENCE_CHARS },
						},
						required: ["leg", "sentence"],
					},
				},
			},
			required: ["headline", "points"],
		},
	},
} as const;

// ---------- The system prompt ----------

// Built once per isolate and shared by every request; the game goes in the
// user message. DRAFT: the wording is validated only by the eval and a read of
// its sample output (#406).
// The game's names for the numbers the input can carry.
const GAME_NUMBER_NAMES = [
	DIM_NAMES.growth,
	DIM_NAMES.orders,
	DIM_NAMES.science,
	...ECO_NAMES,
	DIM_NAMES.mil,
];

export const SUMMARY_SYSTEM_PROMPT = [
	"You write a short summary of one finished Old World game between two players, for the game's overview on Per-Ankh. Old World is a turn-based strategy game.",
	"",
	"The user message gives the two sides and the game's turning points: the stretches of turns where the balance between the two sides shifted most. For each turning point it gives which side was ahead at its first and last turn, the numbers that changed most in favour of the side that gained, each side's values for them at both ends, and the events the game logged in those turns.",
	"",
	`Answer by calling the \`${SUMMARY_TOOL_NAME}\` tool once, with:`,
	"- headline: one line on how the game went.",
	"- points: one entry for every turning point, each with `leg`, the turning point's number, and `sentence`, one sentence about it.",
	"",
	"## Rules",
	"",
	'- Describe what happened in the game over the turning point: which side gained ground, and what changed in its numbers. For example: "Rome pulled ahead, its Growth up from 12.0 to 30.0 and its Orders from 8.6 to 17.4."',
	`- Name numbers as the game does: ${GAME_NUMBER_NAMES.slice(0, -1).join(", ")} and ${GAME_NUMBER_NAMES[GAME_NUMBER_NAMES.length - 1]}. Mention at most the two largest changes the message lists for that turning point.`,
	"- Where the events include a city founded, a war declared, a battle, a wonder or a new ruler, you may mention one or two in the same sentence, as things that happened in those turns.",
	'- Never say that something caused a change. The events are what the game logged in the same turns, not causes. Do not write "because", "after", "thanks to", "led to", "due to", "as a result", "following", "drove", "driven" or "so", and do not join an event to a change with "as" or "when".',
	'- Never evaluate play. Do not judge a decision or a player: no "mistake", "blunder", "brilliant", "strong", "weak" or "should have".',
	"- Use only numbers that appear in that turning point's part of the message, written as they appear there.",
	"- Say that a side is ahead, leads or trails only where the message shows it.",
	"- Name a side by its label, exactly as the message writes it.",
	"- Name no winner or result that the message does not give.",
	"- Write in English, whatever language the events are in. Do not quote an event's text: say in your own words what it records.",
	"- The turn range is shown beside each sentence, so a sentence need not repeat it.",
].join("\n");

// ---------- The request ----------

// A plain object type rather than an interface: the AI binding's unknown-model
// overload takes Record<string, unknown>, which an interface does not satisfy.
export type SummaryModelInputs = {
	messages: { role: "system" | "user"; content: string }[];
	tools: (typeof SUMMARY_TOOL)[];
	tool_choice: "required";
	reasoning_effort: ReasoningEffort;
	max_tokens: number;
	// Sent explicitly, as the ask does: the model pages give no default.
	store: false;
};

export function buildSummaryInputs(
	input: SummaryInput,
	effort: ReasoningEffort,
): SummaryModelInputs {
	return {
		messages: [
			{ role: "system", content: SUMMARY_SYSTEM_PROMPT },
			{ role: "user", content: input.message },
		],
		tools: [SUMMARY_TOOL],
		tool_choice: "required",
		reasoning_effort: effort,
		max_tokens: SUMMARY_MAX_OUTPUT_TOKENS,
		store: false,
	};
}

// What a call is charged before it runs, and after it when its usage is
// unknown. The input is bounded by its UTF-8 bytes, since a byte-level BPE
// tokenizer writes at most one token per byte; the JSON quoting of the request
// covers the chat template's few tokens per message. The output runs to the
// cap, and nothing is priced as cached.
export function reservedUsage(inputs: SummaryModelInputs): AiUsage {
	const bytes = new TextEncoder().encode(
		JSON.stringify({ messages: inputs.messages, tools: inputs.tools }),
	).length;
	return {
		inputTokens: bytes,
		cachedInputTokens: 0,
		outputTokens: inputs.max_tokens,
	};
}

// A call's usage as reported, or the reservation when the reply reported no
// input tokens: every call reads the prompt, so a zero means the reply carried
// no usage, not that the call was free. Cached tokens are a share of input
// tokens, and a reply that claims more is clamped.
export function settledUsage(
	reported: AiUsage | null,
	reserved: AiUsage,
): AiUsage {
	if (!reported || reported.inputTokens <= 0) return reserved;
	return {
		...reported,
		cachedInputTokens: Math.min(
			reported.cachedInputTokens,
			reported.inputTokens,
		),
	};
}

// ---------- The checks ----------

/** What is stored and served: the panel's headline and turning points. */
export interface StoredSummary {
	headline: string;
	points: { start_turn: number; end_turn: number; sentence: string }[];
}

type Checked<T> = { ok: true; value: T } | { ok: false; message: string };

function asRecord(value: unknown): Record<string, unknown> | null {
	return value != null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

// Every number written in a text, as a canonical string: "1,234" is 1234,
// "4.50" is 4.5, and a sign is not part of the number.
export function numbersIn(text: string): Set<string> {
	const out = new Set<string>();
	for (const m of text.matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
		const n = Number(m[0].replace(/,(?=\d)/g, "").replace(/,$/, ""));
		if (Number.isFinite(n)) out.add(String(n));
	}
	return out;
}

// The words that name a dimension in a sentence. The panel's own labels, and
// the other words a sentence reaches for: "economy" is what "eco" stands for,
// and the ECO5 yields are the names the input gives eco by. A bare "power" is
// not one: the battle events are written in power ("army destroyed (-845
// power)"), and a sentence that mentions a battle named military by it, in 3
// of Flash's 116 replies in the eval of 2026-12-04. "Military power" still
// names military, and a power figure quoted as a stat still has to be in the
// input.
const DIM_WORDS: Record<string, RegExp> = {
	growth: /\bgrowth\b/i,
	orders: /\borders\b/i,
	science: /\bscience\b/i,
	eco: new RegExp(`\\b(?:eco|econom(?:y|ic)|${ECO_NAMES.join("|")})\\b`, "i"),
	mil: /\bmilitary\b/i,
};

// The words that say a side is ahead, and the words that say it is behind.
const AHEAD_WORDS = /^(?:ahead|leads?|led|leading|front)$/i;
const BEHIND_WORDS = /^(?:behind|trails?|trailed|trailing)$/i;
// How many words a lead word may follow the side it is about.
const CLAIM_REACH = 4;
// How many words after a lead word the turn it is about may be written, in the
// same clause: "led at T16", "ahead of Rome by T40". A turn further on, or past
// a comma, belongs to something else the sentence says, such as an event's
// turn ("Hatti stayed ahead, …, and Hatti founded Ankuwa in T7").
const TURN_REACH = 4;
// Where a clause ends: a comma, semicolon, colon, dash, or a full stop that is
// not a decimal point.
const CLAUSE_END = /[,;:—]|\.(?!\d)/;

const escapeRegExp = (s: string): string =>
	s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The side a sentence says is ahead, and the turn it says so of, for every
 * such claim. A claim is a lead word ("ahead", "led", "trails"…) within
 * CLAIM_REACH words after a side's label or player name; it is about the
 * nearest side before it, so "Carthage cut Rome's lead" is a claim that Rome
 * led. "Behind" and "trails" claim the other side is ahead. A dimension named
 * between the two makes it a lead on that dimension ("Rome's growth lead"),
 * which is not a claim about the curve. The turn is the first turn written
 * within TURN_REACH words after the lead word, in its clause, or none.
 */
function leadClaims(
	sentence: string,
	input: SummaryInput,
): { aAhead: boolean; turn: number | null }[] {
	type Token = { word: string; at: number };
	const tokens: Token[] = [...sentence.matchAll(/[\p{L}\p{N}']+/gu)].map(
		(m) => ({ word: m[0].replace(/'s$/i, ""), at: m.index ?? 0 }),
	);
	// Where each side is named, by character offset.
	const mentions: { side: "a" | "b"; at: number }[] = [];
	for (const [side, s] of [
		["a", input.a],
		["b", input.b],
	] as const) {
		for (const name of [s.label, s.playerName]) {
			if (name === "") continue;
			const re = new RegExp(
				`(?<![\\p{L}\\p{N}])${escapeRegExp(name)}(?![\\p{L}\\p{N}])`,
				"gu",
			);
			for (const m of sentence.matchAll(re)) {
				mentions.push({ side, at: m.index ?? 0 });
			}
		}
	}
	const claims: { aAhead: boolean; turn: number | null }[] = [];
	tokens.forEach((tok, k) => {
		const ahead = AHEAD_WORDS.test(tok.word);
		if (!ahead && !BEHIND_WORDS.test(tok.word)) return;
		// The nearest mention before the lead word, no more than CLAIM_REACH
		// words back.
		const reachStart = tokens[Math.max(0, k - CLAIM_REACH)].at;
		const named = mentions
			.filter((m) => m.at < tok.at && m.at >= reachStart)
			.sort((x, y) => y.at - x.at)[0];
		if (!named) return;
		const between = sentence.slice(named.at, tok.at);
		// "Power" is no dimension word (DIM_WORDS), but "Rome's power lead" is
		// still a lead on military, not on the curve.
		if (
			Object.values(DIM_WORDS).some((re) => re.test(between)) ||
			/\bpower\b/i.test(between)
		)
			return;
		const rest = sentence.slice(tok.at);
		const clauseLength = rest.search(CLAUSE_END);
		const clauseEnd = tok.at + (clauseLength < 0 ? rest.length : clauseLength);
		const turn = tokens
			.slice(k + 1, k + 1 + TURN_REACH)
			.find((t) => t.at < clauseEnd && /^T\d+$/.test(t.word));
		claims.push({
			aAhead: (named.side === "a") === ahead,
			turn: turn ? Number(turn.word.slice(1)) : null,
		});
	});
	return claims;
}

/**
 * Read the tool's arguments and check them against the input. Returns what is
 * stored, or the first check that failed:
 *
 *   * Every `leg` is one of the selected legs, none repeats, and every leg has
 *     a sentence.
 *   * Every number in a sentence appears in that leg's part of the input, and
 *     every number in the headline appears somewhere in the input.
 *   * A dimension a sentence names is one of the leg's two largest
 *     contributors.
 *   * The side a sentence says is ahead is ahead (p ≥ 0.5 for side a) at the
 *     turn it speaks of: the turn it writes just after the claim, in the same
 *     clause, when that is one of the leg's scored turns, and otherwise either
 *     end of the leg.
 *   * A headline of at most MAX_HEADLINE_CHARS and sentences of at most
 *     MAX_SENTENCE_CHARS.
 */
export function checkSummary(
	argumentsJson: string,
	input: SummaryInput,
): Checked<StoredSummary> {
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
	const headline =
		typeof args.headline === "string" ? args.headline.trim() : "";
	if (headline === "") return { ok: false, message: "No headline" };
	if (headline.length > MAX_HEADLINE_CHARS) {
		return {
			ok: false,
			message: `The headline is ${headline.length} characters, over ${MAX_HEADLINE_CHARS}`,
		};
	}
	const allNumbers = numbersIn(input.message);
	for (const n of numbersIn(headline)) {
		if (!allNumbers.has(n)) {
			return {
				ok: false,
				message: `The headline writes ${n}, which the input does not`,
			};
		}
	}
	if (!Array.isArray(args.points)) {
		return { ok: false, message: "'points' must be a list" };
	}
	if (args.points.length !== input.legs.length) {
		return {
			ok: false,
			message: `${args.points.length} points for ${input.legs.length} turning points`,
		};
	}

	const byLeg = new Map<number, string>();
	for (const raw of args.points) {
		const point = asRecord(raw);
		const leg = point?.leg;
		const sentence =
			typeof point?.sentence === "string" ? point.sentence.trim() : "";
		if (
			typeof leg !== "number" ||
			!Number.isInteger(leg) ||
			leg < 1 ||
			leg > input.legs.length
		) {
			return { ok: false, message: `A point names leg ${String(leg)}` };
		}
		if (byLeg.has(leg)) {
			return { ok: false, message: `Leg ${leg} has two sentences` };
		}
		if (sentence === "") {
			return { ok: false, message: `Leg ${leg} has no sentence` };
		}
		if (sentence.length > MAX_SENTENCE_CHARS) {
			return {
				ok: false,
				message: `Leg ${leg}'s sentence is ${sentence.length} characters, over ${MAX_SENTENCE_CHARS}`,
			};
		}
		const failure = checkSentence(sentence, input.legs[leg - 1], input);
		if (failure) return { ok: false, message: `Leg ${leg}: ${failure}` };
		byLeg.set(leg, sentence);
	}

	return {
		ok: true,
		value: {
			headline,
			points: input.legs.map((leg, i) => ({
				start_turn: leg.swing.startTurn,
				end_turn: leg.swing.endTurn,
				sentence: byLeg.get(i + 1)!,
			})),
		},
	};
}

// Why one sentence fails, or null.
function checkSentence(
	sentence: string,
	leg: SummaryLeg,
	input: SummaryInput,
): string | null {
	const legNumbers = numbersIn(leg.text);
	for (const n of numbersIn(sentence)) {
		if (!legNumbers.has(n)) return `writes ${n}, which its input does not`;
	}
	for (const [dim, re] of Object.entries(DIM_WORDS)) {
		if (re.test(sentence) && !leg.topDims.includes(dim)) {
			return `names ${DIM_LABELS[dim]}, which is not one of its two largest contributors`;
		}
	}
	const ends = [leg.points[0], leg.points[leg.points.length - 1]];
	for (const claim of leadClaims(sentence, input)) {
		const at = leg.points.find((pt) => pt.turn === claim.turn);
		const spoken = at ? [at] : ends;
		const holds = spoken.some((pt) => pt.p >= 0.5 === claim.aAhead);
		// The side by letter, not by label: the message goes on log lines, and
		// a label can carry a player's name.
		if (!holds) {
			return `says side ${claim.aAhead ? "A" : "B"} is ahead${at ? ` at T${at.turn}` : ""}, which the curve does not show`;
		}
	}
	return null;
}

// ---------- One game ----------

export interface SummaryDeps {
	// One model call. Throws when the model is unavailable.
	callModel: (inputs: SummaryModelInputs) => Promise<unknown>;
	effort?: ReasoningEffort;
}

export type SummaryOutcome = {
	// As the reply reported it; null when the reply could not be read.
	usage: AiUsage | null;
	// The tool arguments, verbatim, for the eval's report.
	arguments: string | null;
} & (
	{ kind: "done"; summary: StoredSummary } | { kind: "failed"; message: string }
);

/**
 * Write one game's summary: one call, and the checks on its reply. No retry
 * within an attempt: a failed check is the attempt's outcome, and the next
 * signed-in view is the retry (store.ts). A model call that throws propagates.
 */
export async function writeSummary(
	input: SummaryInput,
	deps: SummaryDeps,
): Promise<SummaryOutcome> {
	const inputs = buildSummaryInputs(
		input,
		deps.effort ?? SUMMARY_REASONING_EFFORT,
	);
	const result = await deps.callModel(inputs);
	let reply: ModelReply;
	try {
		reply = readModelReply(result);
	} catch (e) {
		return {
			kind: "failed",
			message: `Unreadable reply: ${e instanceof Error ? e.message : String(e)}`,
			usage: null,
			arguments: null,
		};
	}
	const args = reply.call?.function.arguments ?? null;
	if (!reply.call || reply.call.function.name !== SUMMARY_TOOL_NAME || !args) {
		return {
			kind: "failed",
			message: `The reply did not call the ${SUMMARY_TOOL_NAME} tool`,
			usage: reply.usage,
			arguments: args,
		};
	}
	const checked = checkSummary(args, input);
	return checked.ok
		? {
				kind: "done",
				summary: checked.value,
				usage: reply.usage,
				arguments: args,
			}
		: {
				kind: "failed",
				message: checked.message,
				usage: reply.usage,
				arguments: args,
			};
}
