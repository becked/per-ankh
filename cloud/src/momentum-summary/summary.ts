// The momentum summary (issue #406): a one-line headline and one or two
// sentences for each of up to MAX_SWINGS stretches of the game, for the
// momentum panel on a two-human game's Overview tab, written once by a Workers
// AI model and stored (store.ts).
//
// The stretches are the swing selector's legs (momentum-swings.ts). They run
// end to end over most games, so read in order the sentences are a summary of
// the game. For each one the model reads which side was ahead at both ends,
// and what happened in it, read off the lead runs (leadRuns); the dimension
// that moved the curve most toward the side that gained, by the panel's name
// (namedDims), with the values at both ends of the side whose change moved it
// more (legNumbers); and the panel's turn
// summary rows inside the leg (momentum-rows.ts), selected by the row rules
// below, as the turns' events. For the headline it reads who was ahead over
// each part of the game, and for how many turns.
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
	relativePowerGap,
	yieldSeries,
	type MomentumInput,
	type MomentumPoint,
} from "../momentum";
import {
	DIM_NAMES,
	ECO_NAMES,
	logRow,
	logsFor,
	MILITARY_LOSS_KIND,
	militaryLossesFor,
	SUMMARY_ROW_KINDS,
	type SideLabels,
	type SummaryRow,
} from "../momentum-rows";
import {
	LASTING_LEAD_TURNS,
	leadRuns,
	MAX_SWINGS,
	momentumSwings,
	type LeadRun,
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
import { nationName, playerLabels } from "../../../src/lib/utils/formatting";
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
// headline and MAX_SWINGS (6) 400-character sentences, so the cap is what
// stops a runaway reply.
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
export const SUMMARY_PROMPT_VERSION = 2;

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
// The turns a headline may write, as the prompt asks. Without the check, 20
// of 58 headlines in the eval of 2026-12-05 wrote more, up to 8, walking the
// lead runs one by one.
export const MAX_HEADLINE_TURNS = 2;
// A stretch's text was one sentence then. It is up to two now, so its bound is
// half as long again.
export const MAX_SENTENCE_CHARS = 600;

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

/**
 * A turn summary row, at the scored turn the panel shows it under. A side's
 * losses over several turns are one row, from `turn` to `lastTurn`, and so are
 * its cities founded.
 */
export type LegRow = SummaryRow & {
	turn: number;
	lastTurn?: number;
};

/**
 * A number a sentence may quote: the side whose change moved it more, and that
 * side's values at the leg's two ends, as the input writes them. The other
 * side's values are not given, so a sentence cannot quote the wrong side.
 */
export interface LegNumber {
	/** The dimension the number belongs to. */
	dim: string;
	/** The number's name: the dimension's, or for eco the yield's. */
	name: string;
	/** The side whose change moved it further toward the side that gained. */
	mover: "a" | "b";
	from: string;
	to: string;
}

export interface SummaryLeg {
	swing: MomentumSwing;
	rows: LegRow[];
	/**
	 * Every scored point of the leg, both ends included, and whether side `a`
	 * holds the lead there by the lead runs (leadRuns): a new leader counts
	 * once it has stayed ahead LASTING_LEAD_TURNS. The input's "Ahead at"
	 * lines and the lead check read this, so a sentence's "ahead" means what
	 * the headline's does.
	 */
	points: { turn: number; aAhead: boolean }[];
	/** The dimension that moved the curve most toward the gainer, if any. */
	topDims: string[];
	/** topDims' numbers: one per dimension, and one per yield for eco. */
	numbers: LegNumber[];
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

// The event-log rows a stretch keeps besides its city counts and losses
// (rule 7), at most one of each kind. In test-data/saves/, 126 of the 198
// selected stretches have more kinds than that, and 20 have none.
export const MAX_LEG_LOG_ROWS = 2;

/** The kind of the row that counts one side's cities founded in a stretch. */
export const CITIES_FOUNDED_KIND = "cities founded";

// Rule 7's order of kinds: a row of an earlier kind is kept first. Rule 6
// leaves only the diplomacy between the two sides: war, truce and peace
// between them.
const EVENT_PRIORITY: readonly string[] = [
	SUMMARY_ROW_KINDS.TEAM_DIPLOMACY,
	SUMMARY_ROW_KINDS.WONDER_ACTIVITY,
	SUMMARY_ROW_KINDS.RELIGION_FOUNDED,
	SUMMARY_ROW_KINDS.THEOLOGY_ESTABLISHED,
	SUMMARY_ROW_KINDS.CHARACTER_SUCCESSION,
	SUMMARY_ROW_KINDS.LAW_ADOPTED,
	SUMMARY_ROW_KINDS.OCCURRENCE,
];

/** What legRows reads besides the curve. */
export interface LegRowSources {
	labels: SideLabels;
	/** Side a's player name, then side b's: a row one player logged carries it. */
	playerNames: readonly string[];
	/**
	 * Side a's player id (Player.xmlId), then side b's: a merged row's owners
	 * (EventLog.player_xml_ids) and a link to a player carry it.
	 */
	playerIds: readonly number[];
	eventLogs: readonly EventLog[];
	/** The leg's named dimensions (SummaryLeg.topDims). */
	dims: readonly string[];
}

// Rule 1: the side that logged a row, "both" for a row only the two sides
// logged, or null for a row another player logged. The parser merges an
// event several players logged into one row with no player name, and keeps
// who logged it in player_xml_ids, which a blob parsed before PARSER_VERSION
// 2.14.0 does not have. Of the 331 rows the selected stretches in
// test-data/saves/ keep, 172 are rows both sides logged.
function loggedBy(e: EventLog, src: LegRowSources): 0 | 1 | "both" | null {
	if (e.player_name != null) {
		const seat = src.playerNames.indexOf(e.player_name);
		return seat === 0 || seat === 1 ? seat : null;
	}
	const owners = e.player_xml_ids ?? [];
	if (owners.length === 0 || !owners.every((id) => src.playerIds.includes(id)))
		return null;
	const seats = new Set(owners.map((id) => src.playerIds.indexOf(id)));
	return seats.size === 2 ? "both" : seats.has(0) ? 0 : 1;
}

// A wonder's rows link it by its type and tile.
const WONDER_LINK = /HELP_IMPROVEMENT,(\w+),(-?\d+)/;

// Rule 5: the turn each wonder's first row was logged, which is when its
// construction began. A row at a later turn is its completion. The text
// cannot tell the two apart: it is in the logging player's language, and the
// word order differs between languages. Of the 309 wonders in the 58
// two-human saves in test-data/saves/, 251 have two rows, 36 have one and 22
// have three or four.
function wonderStarts(eventLogs: readonly EventLog[]): Map<string, number> {
	const starts = new Map<string, number>();
	for (const e of eventLogs) {
		if (e.log_type !== "WONDER_ACTIVITY") continue;
		const m = (e.description ?? "").match(WONDER_LINK);
		if (!m) continue;
		const key = `${m[1]},${m[2]}`;
		starts.set(key, Math.min(starts.get(key) ?? e.turn, e.turn));
	}
	return starts;
}

const PLAYER_LINK = /HELP_SELECT_PLAYER,(\d+)\b/g;

// A succession row's text. The game's names the ruler ("King Philip II the
// New has taken the throne"), which a sentence repeated. Player.addLeader logs
// a succession only to the player whose ruler changed, so the row's side is
// that player's. An abdication is logged there too, ahead of the new ruler's
// row: all 37 in test-data/saves/ share a turn and a side with one, so it reads
// the same, and rule 7's one row of a kind keeps one of the two.
const NEW_RULER_TEXT = "new ruler";

// Rule 4: how many more cities one side has to found in a stretch than the
// other for the stretch to count them. 157 of the 198 selected stretches in
// test-data/saves/ have a city founded, and every sentence of one counted
// them. A gap of 2 keeps the count in 53.
const CITY_GAP = 2;

// Whether a row's text opens with a link to a player, as the target of a war
// writes it ("Persia (Bluntmagic) Declared War on us"), where the side that
// declared writes "Declared War on Hatti". In test-data/saves/, 49 of the 107
// diplomacy rows between the two sides open with one, in English and German,
// and each has the declarer's row at the same turn. No peace or truce row
// does.
const OPENS_WITH_PLAYER =
	/^\s*(?:<[^>]*>\s*)*<link="HELP_LINK,HELP_SELECT_PLAYER,/;

// Rule 6: whether a diplomacy row is between the two sides: it links the side
// that did not log it, or either side when both did. In the selected stretches
// in test-data/saves/, 95 of the 139 diplomacy rows the two sides logged are.
function betweenSides(
	e: EventLog,
	seat: 0 | 1 | "both",
	src: LegRowSources,
): boolean {
	for (const m of (e.description ?? "").matchAll(PLAYER_LINK)) {
		const linked = src.playerIds.indexOf(Number(m[1]));
		if (linked >= 0 && linked !== seat) return true;
	}
	return false;
}

// Rule 3: each side's losses over a stretch, as one row with what it lost in
// all: "lost 384", which a sentence writes as "Greece lost 384 Military
// Power". The panel's "down 80" per turn, summed as "down on 2 turns, 384 in
// all", was copied as "fell on 2 turns by 384 in all". The turns the
// panel counts as losses (militaryLossesFor) are the ones summed.
function lossRows(
	points: readonly MomentumPoint[],
	swing: MomentumSwing,
	labels: SideLabels,
): LegRow[] {
	const sides = [
		{ who: labels.a, power: (pt: MomentumPoint): number => pt.sa[3] },
		{ who: labels.b, power: (pt: MomentumPoint): number => pt.sb[3] },
	];
	return sides.flatMap(({ who, power }): LegRow[] => {
		const losses: { turn: number; drop: number }[] = [];
		for (let i = swing.startIndex + 1; i <= swing.endIndex; i++) {
			const lost = militaryLossesFor(points[i], points[i - 1], labels).some(
				(r) => r.who === who,
			);
			if (lost) {
				losses.push({
					turn: points[i].turn,
					drop: power(points[i - 1]) - power(points[i]),
				});
			}
		}
		if (losses.length === 0) return [];
		const total = Math.round(losses.reduce((sum, l) => sum + l.drop, 0));
		const last = losses[losses.length - 1].turn;
		return [
			{
				kind: MILITARY_LOSS_KIND,
				who,
				text: `lost ${total.toLocaleString("en-US")}`,
				turn: losses[0].turn,
				...(last > losses[0].turn ? { lastTurn: last } : {}),
			},
		];
	});
}

/**
 * The turn summary rows inside a stretch — from the rows the panel shows at
 * each scored point after the stretch's start, up to its end — by the row
 * rules (#406):
 *
 *   1. Keep the event-log rows one of the two sides logged, under its label,
 *      and the rows only the two sides logged, under none: their text names
 *      who acted. A row another player logged is a third nation's, and is
 *      dropped.
 *   2. Drop tech rows. Science is a model dimension, so the stretch's numbers
 *      already carry it.
 *   3. Keep Military Power rows only in a stretch that names Military Power,
 *      as one row per side for all of its losses there. A sentence that
 *      quotes one names the dimension, which the dimension check refuses in
 *      any other stretch. In test-data/saves/ this drops 125 of the 210
 *      Military Power rows in selected stretches. The 85 rows in the 37
 *      stretches that name it become 42.
 *   4. Count each side's cities founded, as one row from its first city's
 *      turn to its last, where one side founded CITY_GAP more than the
 *      other: how many cities a side founded says more about the game than
 *      which ones.
 *   5. Keep a wonder's row only at its completion (wonderStarts).
 *   6. Keep a diplomacy row only between the two sides (betweenSides): a
 *      side's war or peace with a third nation is not about the duel.
 *   7. Keep MAX_LEG_LOG_ROWS of the other rows, at most one of each kind: by
 *      kind in EVENT_PRIORITY's order; within a kind, the row nearest the
 *      stretch's two largest single-turn moves; then in log order. Of the two
 *      rows of one war at one turn, the declarer's (OPENS_WITH_PLAYER).
 *
 * The panel's own four-row cap is per turn and stays in the panel.
 */
export function legRows(
	points: readonly MomentumPoint[],
	swing: MomentumSwing,
	src: LegRowSources,
): LegRow[] {
	const starts = wonderStarts(src.eventLogs);
	const cityTurns: [number[], number[]] = [[], []];
	const logged: { row: LegRow; rank: number; reported: boolean }[] = [];
	const moves: { turn: number; move: number }[] = [];
	for (let i = swing.startIndex + 1; i <= swing.endIndex; i++) {
		const pt = points[i];
		const before = points[i - 1];
		const turn = pt.turn;
		moves.push({ turn, move: Math.abs(pt.p - before.p) });
		for (const e of logsFor(pt, before, src.eventLogs)) {
			const seat = loggedBy(e, src);
			if (seat == null || e.log_type === "TECH_DISCOVERED") continue;
			if (e.log_type === "CITY_FOUNDED") {
				// A city is founded by one side; a merged row would be two.
				if (seat !== "both") cityTurns[seat].push(turn);
				continue;
			}
			if (e.log_type === "WONDER_ACTIVITY") {
				const m = (e.description ?? "").match(WONDER_LINK);
				if (!m || e.turn <= (starts.get(`${m[1]},${m[2]}`) ?? e.turn)) continue;
			}
			if (e.log_type === "TEAM_DIPLOMACY" && !betweenSides(e, seat, src))
				continue;
			const row = logRow(e);
			if (e.log_type === "CHARACTER_SUCCESSION") row.text = NEW_RULER_TEXT;
			const k = EVENT_PRIORITY.indexOf(row.kind);
			logged.push({
				row: {
					...row,
					// The side's label, as the sentences name it: a player's
					// name left the model to match it to a side, and it named
					// the wrong one.
					who:
						seat === "both" ? null : seat === 0 ? src.labels.a : src.labels.b,
					turn,
				},
				// A kind EVENT_PRIORITY does not list goes last.
				rank: k < 0 ? EVENT_PRIORITY.length : k,
				reported:
					e.log_type === "TEAM_DIPLOMACY" &&
					OPENS_WITH_PLAYER.test(e.description ?? ""),
			});
		}
	}
	const largest = [...moves]
		.sort((x, y) => y.move - x.move)
		.slice(0, 2)
		.map((m) => m.turn);
	const distance = (row: LegRow): number =>
		Math.min(...largest.map((t) => Math.abs(row.turn - t)));
	// Both sides log a war between them. Where the stretch has both rows,
	// the one the target logged goes, so the sentence tells the war from the
	// side that declared it.
	const reported = logged.filter(
		(x) =>
			x.reported &&
			logged.some(
				(y) =>
					!y.reported && y.row.kind === x.row.kind && y.row.turn === x.row.turn,
			),
	);
	const kept: LegRow[] = [];
	// A stable sort, so rows of one kind equally near keep log order.
	const ranked = logged
		.filter((x) => !reported.includes(x))
		.sort((x, y) => x.rank - y.rank || distance(x.row) - distance(y.row));
	for (const { row } of ranked) {
		if (kept.length === MAX_LEG_LOG_ROWS) break;
		if (!kept.some((k) => k.kind === row.kind)) kept.push(row);
	}
	const lopsided =
		Math.abs(cityTurns[0].length - cityTurns[1].length) >= CITY_GAP;
	const cities = cityTurns.flatMap((turns, seat): LegRow[] =>
		!lopsided || turns.length === 0
			? []
			: [
					{
						kind: CITIES_FOUNDED_KIND,
						who: seat === 0 ? src.labels.a : src.labels.b,
						text: String(turns.length),
						turn: turns[0],
						...(turns.at(-1)! > turns[0] ? { lastTurn: turns.at(-1)! } : {}),
					},
				],
	);
	const losses = src.dims.includes("mil")
		? lossRows(points, swing, src.labels)
		: [];
	// Turn order, losses first within a turn, as the panel orders its rows.
	return [...losses, ...cities, ...kept].sort((x, y) => x.turn - y.turn);
}

// ---------- The named dimensions and their numbers ----------

/**
 * The dimension a leg names: of those whose share moved the curve toward the
 * side that gained, and whose own number (the scorer's raw lead) moved that
 * way too, the one with the largest share. A share can move toward the gainer
 * while the number moves against it, because a dimension's weight and
 * per-turn scale shift over the game; then no side's change moved it, and
 * there is no side for a sentence to name. In 6 of the 198 selected legs in
 * test-data/saves/ the largest share's number moved against the gainer, 5 of
 * them military power, and the leg names the next one. Every leg names one.
 */
export function namedDims(
	swing: MomentumSwing,
	points: readonly MomentumPoint[],
	dims: readonly string[],
): string[] {
	const toward = swing.pEnd >= swing.pStart ? 1 : -1;
	const start = points[swing.startIndex];
	const end = points[swing.endIndex];
	const ranked = dims
		.map((dim, j) => ({
			dim,
			v: Math.round(swing.share[j] * toward * 100) / 100 + 0,
			raw: (end.raw[j] - start.raw[j]) * toward,
		}))
		.filter((r) => r.v > 0 && r.raw > 0)
		.sort((x, y) => y.v - x.v);
	return ranked.slice(0, 1).map((r) => r.dim);
}

// Each dimension's own number in `sa`/`sb`, and its decimals: growth, orders
// and science yield rates to one decimal, military power whole. Eco has no
// single number, so its yields' rates are used instead, to one decimal.
const STATS: Record<string, { index: number; dp: number }> = {
	growth: { index: 0, dp: 1 },
	orders: { index: 1, dp: 1 },
	science: { index: 2, dp: 1 },
	mil: { index: 3, dp: 0 },
};
const ECO_DP = 1;

const fmtStat = (v: number, dp: number): string =>
	v.toLocaleString("en-US", {
		minimumFractionDigits: dp,
		maximumFractionDigits: dp,
	});

type YieldRates = ReturnType<typeof yieldSeries>;

// The part of a dimension's change that side a's change accounts for, by the
// scorer's own function of the two sides' values (featsAt), averaged over both
// orders of applying the two changes so that a's part and b's add up to the
// whole. For the plain gap a − b it is exactly a's change and minus b's.
function aPart(
	f: (a: number, b: number) => number,
	[a0, b0]: readonly [number, number],
	[a1, b1]: readonly [number, number],
): number {
	return (f(a1, b0) - f(a0, b0) + (f(a1, b1) - f(a0, b1))) / 2;
}

const gap = (a: number, b: number): number => a - b;

function legNumber(
	dim: string,
	name: string,
	f: (a: number, b: number) => number,
	start: readonly [number, number],
	end: readonly [number, number],
	dp: number,
	toward: number,
): LegNumber {
	const total = (f(end[0], end[1]) - f(start[0], start[1])) * toward;
	const partA = aPart(f, start, end) * toward;
	// Index 0 is side a's value, 1 side b's.
	const mover = partA >= total - partA ? 0 : 1;
	return {
		dim,
		name,
		mover: mover === 0 ? "a" : "b",
		from: fmtStat(start[mover], dp),
		to: fmtStat(end[mover], dp),
	};
}

/**
 * The numbers for a leg's named dimensions, and which side's change moved each
 * one further toward the side that gained. The split follows how the scorer
 * builds the dimension (featsAt): Growth, Orders and Science are the gap
 * between the two sides' rates, and military power is the gap relative to the
 * two sides' mean. Eco is a tally of which side makes more of each ECO5 yield,
 * so its numbers are the yields whose leader moved toward the gainer, each
 * split as a gap.
 */
export function legNumbers(
	dims: readonly string[],
	start: MomentumPoint,
	end: MomentumPoint,
	ya: YieldRates,
	yb: YieldRates,
	toward: number,
): LegNumber[] {
	return dims.flatMap((dim): LegNumber[] => {
		if (dim === "eco") {
			return ECO5.flatMap((y, k) => {
				// An absent eco yield is no income, as the scorer reads it.
				const at = (pt: MomentumPoint): [number, number] => [
					ya.get(y)?.get(pt.turn) ?? 0,
					yb.get(y)?.get(pt.turn) ?? 0,
				];
				const s = at(start);
				const e = at(end);
				const lead = ([a, b]: [number, number]): number => Math.sign(a - b);
				if ((lead(e) - lead(s)) * toward <= 0) return [];
				return [legNumber(dim, ECO_NAMES[k], gap, s, e, ECO_DP, toward)];
			});
		}
		const { index, dp } = STATS[dim];
		return [
			legNumber(
				dim,
				DIM_NAMES[dim],
				dim === "mil" ? relativePowerGap : gap,
				[start.sa[index], start.sb[index]],
				[end.sa[index], end.sb[index]],
				dp,
				toward,
			),
		];
	});
}

// ---------- Formatting the input ----------

function rowLine(row: LegRow): string {
	const who = row.who ? `${row.who}: ` : "";
	const turns =
		row.lastTurn != null ? `T${row.turn} to T${row.lastTurn}` : `T${row.turn}`;
	return `- ${turns} ${row.kind}: ${who}${row.text}`;
}

/**
 * A stretch's direction in plain words, written here rather than by the model,
 * which given the facts alone wrote figures of speech ("turned the tables",
 * "pushed back on the numbers"). One of three, read off the lead runs:
 *   * a lasting lead change inside the stretch: "Greece took the lead at T14
 *     and kept it", each change in turn when there are more (2 of 198 stretches
 *     in the 58 two-human saves have two or three, and 77 have one);
 *   * the side the stretch moved toward ahead throughout: "Greece extended its
 *     lead" (65);
 *   * that side behind throughout: "Aksum closed the gap but Greece stayed
 *     ahead" (54).
 * Whoever holds the lead at the stretch's end holds the last change inside it,
 * so "kept it" holds to the end of the stretch.
 */
function whatHappened(
	leg: Omit<SummaryLeg, "text">,
	label: (side: "a" | "b") => string,
	leadChanges: readonly LeadRun[],
): string {
	const s = leg.swing;
	const gainer: "a" | "b" = s.pEnd >= s.pStart ? "a" : "b";
	if (leadChanges.length > 0) {
		const changes = leadChanges.map(
			(r, i) =>
				`${label(r.aAhead ? "a" : "b")} took ${i === 0 ? "the lead" : "it back"} at T${r.startTurn}`,
		);
		return `${changes.join(", ")} and kept it.`;
	}
	const leader: "a" | "b" = leg.points[0].aAhead ? "a" : "b";
	return leader === gainer
		? `${label(gainer)} extended its lead.`
		: `${label(gainer)} closed the gap but ${label(leader)} stayed ahead.`;
}

function legText(
	n: number,
	leg: Omit<SummaryLeg, "text">,
	sides: { a: SummarySide; b: SummarySide },
	leadChanges: readonly LeadRun[],
): string {
	const s = leg.swing;
	const label = (side: "a" | "b"): string => sides[side].label;
	// Ahead as the lead check reads it: by the lead runs.
	const ahead = (pt: { aAhead: boolean }): string =>
		label(pt.aAhead ? "a" : "b");
	const gainer = label(s.pEnd >= s.pStart ? "a" : "b");
	const numberLine = (x: LegNumber): string =>
		`${x.name}: ${label(x.mover)} ${x.from} to ${x.to}.`;
	// The number line names the change. A line naming it again was copied
	// into sentences as "the largest change toward Greece was Science".
	const changes =
		leg.topDims.length === 0
			? [`No number changed in ${gainer}'s favour.`]
			: [];
	// Eco's number lines are its yields, one each. A line naming them
	// together ("the lead in Money, Iron and Wood moved toward Persia") was
	// copied into sentences word for word.
	const numbers = leg.numbers.map(numberLine);
	return [
		`## Stretch ${n}: T${s.startTurn} to T${s.endTurn}`,
		`Ahead at T${s.startTurn}: ${ahead(leg.points[0])}. Ahead at T${s.endTurn}: ${ahead(leg.points[leg.points.length - 1])}.`,
		`What happened: ${whatHappened(leg, label, leadChanges)}`,
		...changes,
		...numbers,
		"Events:",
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

	// A row one player logged is matched to a side on the save's player name,
	// which is what the row carries. Every side of the 58 two-human saves in
	// test-data/saves/ has one; the empty names are single-player saves'.
	const playerNames = [ha.player_name, hb.player_name];
	const playerIds = [ha.player_index, hb.player_index];
	const eventLogs = blob.event_logs ?? [];
	const ya = yieldSeries(momentumInput, ha.player_index);
	const yb = yieldSeries(momentumInput, hb.player_index);
	const runs = leadRuns(curve);
	// The run a scored turn falls in: the last to start by it. The first run
	// starts at the first scored turn, so there is always one.
	const runLeaderA = (turn: number): boolean =>
		runs.filter((r) => r.startTurn <= turn).at(-1)!.aAhead;
	const legs = momentumSwings(curve).map((swing, i): SummaryLeg => {
		const topDims = namedDims(swing, curve.points, curve.dims);
		const rows = legRows(curve.points, swing, {
			labels: { a: a.label, b: b.label },
			playerNames,
			playerIds,
			eventLogs,
			dims: topDims,
		});
		const partial = {
			swing,
			rows,
			points: curve.points
				.slice(swing.startIndex, swing.endIndex + 1)
				.map((pt) => ({ turn: pt.turn, aAhead: runLeaderA(pt.turn) })),
			topDims,
			numbers: legNumbers(
				topDims,
				curve.points[swing.startIndex],
				curve.points[swing.endIndex],
				ya,
				yb,
				swing.pEnd >= swing.pStart ? 1 : -1,
			),
		};
		// A run after the first starts at a lasting lead change. It falls
		// inside the stretch that moves the curve onto its first turn.
		const leadChanges = runs
			.slice(1)
			.filter(
				(r) => r.startTurn > swing.startTurn && r.startTurn <= swing.endTurn,
			);
		return {
			...partial,
			text: legText(i + 1, partial, { a, b }, leadChanges),
		};
	});

	// Each run's length, so the headline can tell the leads that decided the
	// game from a brief one.
	// Runs as turn counts, with the turn of the last change of lead. Written
	// as turn ranges ("Greece T2 to T123"), the runs were copied into
	// headlines: 13 of 48 in the eval of 2026-12-05 wrote "from T2", the
	// curve's first scored turn, and 10 more were refused for naming three
	// turns or more. The last run ends on the final turn in all 58 games of
	// test-data/saves/.
	const runsText = runs
		.map((r, k) => {
			const turns = r.endTurn - r.startTurn + 1;
			const count = `${turns} turn${turns === 1 ? "" : "s"}`;
			const end = r.endTurn === finalTurn ? "the end" : `T${r.endTurn}`;
			const span =
				runs.length === 1
					? `, from the start to ${end}`
					: k === 0
						? " from the start"
						: k === runs.length - 1
							? ` to ${end}`
							: "";
			return `${k > 0 ? "then " : ""}${r.aAhead ? a.label : b.label}${span} (${count})`;
		})
		.join(", ");
	const lastChange =
		runs.length > 1
			? ` The lead last changed at T${runs.at(-1)!.startTurn}.`
			: "";
	const base = { a, b, finalTurn, winner };
	const message = [
		sideLine("A", a),
		sideLine("B", b),
		`Final turn: T${finalTurn}. ${winnerText(base)}`,
		`Who was ahead, counting a new leader once it stayed ahead ${LASTING_LEAD_TURNS} turns: ${runsText}.${lastChange}`,
		"",
		legs.length > 0
			? `The game has ${legs.length} stretch${legs.length === 1 ? "" : "es"}.`
			: "Neither side moved far ahead, so the game has no stretches. Write the headline only, and an empty list of points.",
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
			"Write the game's headline and one or two sentences for each stretch.",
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
								description: "The stretch's number.",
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
	"The user message gives the two sides, which side was ahead over each part of the game and for how many turns, and the game's stretches: runs of turns, in order, over each of which the game moved toward one side. For each stretch it gives which side was ahead at its first and last turn, what happened in it, the number that changed most in favour of the side that gained, with the values at both ends of the side whose change moved it more, and its events.",
	"",
	`Answer by calling the \`${SUMMARY_TOOL_NAME}\` tool once, with:`,
	'- headline: one line on how the game went, in words: which side led over the parts of the game that decided it, and the result the message gives. Take who was ahead, and for how long, from the message\'s line on who was ahead. Do not list every change of lead. Name at most two turn numbers, such as T95. Do not write "first half" or "second half". For example: "Rome led for most of the game, though Carthage briefly led in the middle, and Rome won on T110."',
	"- points: one entry for every stretch, each with `leg`, the stretch's number, and `sentence`, one or two sentences about it: the first on what happened and the change, the second on the events. Read in order, the stretches are a summary of the game, so write each one to follow on from the one before.",
	"",
	"## Rules",
	"",
	'- Open each stretch with its "What happened" line, as the message writes it. Then say what changed in the numbers.',
	`- Name numbers as the game does: ${GAME_NUMBER_NAMES.slice(0, -1).join(", ")} and ${GAME_NUMBER_NAMES[GAME_NUMBER_NAMES.length - 1]}.`,
	"- Give the change the message lists for the stretch, with its start and end values as the message gives them, for the side the message names.",
	"- Where a stretch lists no number that changed, give no numbers.",
	'- Write in plain words, with no figures of speech: not "turned the tables", "swung", "pushed back" or "the balance".',
	'- In the second sentence, give the stretch\'s events as things that happened in it. Write a count of cities in words, as "one city" or "three cities". Give no turn for an event. Where a stretch lists no events, write one sentence.',
	'- Never say that something caused a change. The events are what the game logged in the same turns, not causes. Do not write "because", "after", "thanks to", "led to", "due to", "as a result", "following", "drove", "driven" or "so", and do not join an event to a change with "as" or "when".',
	'- Never evaluate play. Do not judge a decision or a player: no "mistake", "blunder", "brilliant", "strong", "weak" or "should have".',
	"- Use only numbers that appear in that stretch's part of the message, written as they appear there.",
	"- Say that a side is ahead, leads or trails only where the message shows it.",
	"- Name a side by its label, exactly as the message writes it.",
	"- Name no winner or result that the message does not give.",
	"- Write in English, whatever language the events are in. Do not quote an event's text: say in your own words what it records.",
	'- The turn range is shown beside each stretch: do not repeat it, and do not write "in these turns" or "in those turns".',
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

/** What is stored and served: the headline and the stretches' sentences. */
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

// The words that name a dimension in a sentence: the panel's names, and the
// other words a sentence reaches for. "Economy" is what eco stands for, and the
// ECO5 yields are the names the input gives eco by. A bare "power" names
// military power.
const DIM_WORDS: Record<string, RegExp> = {
	growth: /\bgrowth\b/i,
	orders: /\borders\b/i,
	science: /\bscience\b/i,
	eco: new RegExp(`\\b(?:eco|econom(?:y|ic)|${ECO_NAMES.join("|")})\\b`, "i"),
	mil: /\b(?:military|power)\b/i,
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
// The words that make the side named after them an object rather than the
// subject of the clause: "Maurya gained ground on Yuezhi and took the lead".
const OBJECT_PREPOSITIONS = /^(?:on|over|against|from|with|past|than|to)$/i;

const escapeRegExp = (s: string): string =>
	s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Whether a name is written in a text as a whole word, case ignored.
const wordIn = (name: string, text: string): boolean =>
	new RegExp(
		`(?<![\\p{L}\\p{N}])${escapeRegExp(name)}(?![\\p{L}\\p{N}])`,
		"iu",
	).test(text);

/**
 * The side a sentence says is ahead, and the turn it says so of, for every
 * such claim. A claim is a lead word ("ahead", "led", "trails"…) within
 * CLAIM_REACH words after a side's label or player name; it is about the
 * nearest side before it, so "Carthage cut Rome's lead" is a claim that Rome
 * led. Where that side is named after a preposition ("on Yuezhi"), it is the
 * object of the clause, and the claim is about the nearest side named before
 * it in the clause that is not an object. "Behind" and "trails" claim the
 * other side is ahead. A dimension named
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
	// Where each side is named, by character offset, and whether it is named
	// as the object of a preposition. A possessive ("on Rome's lead") is not:
	// the lead is Rome's.
	const mentions: { side: "a" | "b"; at: number; object: boolean }[] = [];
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
				const at = m.index ?? 0;
				const before = tokens.filter((t) => t.at < at).at(-1);
				const possessive = /^['’]s\b/i.test(sentence.slice(at + name.length));
				mentions.push({
					side,
					at,
					object:
						before != null &&
						OBJECT_PREPOSITIONS.test(before.word) &&
						!possessive,
				});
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
		const nearest = mentions
			.filter((m) => m.at < tok.at && m.at >= reachStart)
			.sort((x, y) => y.at - x.at)[0];
		if (!nearest) return;
		let named = nearest;
		if (nearest.object) {
			let clauseStart = 0;
			for (const m of sentence
				.slice(0, tok.at)
				.matchAll(new RegExp(CLAUSE_END.source, "g"))) {
				clauseStart = (m.index ?? 0) + 1;
			}
			const subject = mentions
				.filter((m) => !m.object && m.at >= clauseStart && m.at < nearest.at)
				.sort((x, y) => y.at - x.at)[0];
			if (!subject) return;
			named = subject;
		}
		const between = sentence.slice(named.at, tok.at);
		if (Object.values(DIM_WORDS).some((re) => re.test(between))) return;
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
 *   * A dimension a sentence names is one of the leg's named dimensions.
 *   * A sentence that names a dimension writes the start and end values of
 *     the side whose change moved it more. For eco, every yield it names, or
 *     one of the leg's yields if it names none.
 *   * The side a sentence says is ahead holds the lead, by the lead runs
 *     (SummaryLeg.points), at the turn it speaks of: the turn it writes just
 *     after the claim, in the same clause, when that is one of the leg's
 *     scored turns, and otherwise either end of the leg.
 *   * A headline of at most MAX_HEADLINE_CHARS that writes at most
 *     MAX_HEADLINE_TURNS turns, and sentences of at most MAX_SENTENCE_CHARS.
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
	const turns = new Set(headline.match(/\bT\d+\b/g) ?? []);
	if (turns.size > MAX_HEADLINE_TURNS) {
		return {
			ok: false,
			message: `The headline writes ${turns.size} turns, over ${MAX_HEADLINE_TURNS}`,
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
			message: `${args.points.length} points for ${input.legs.length} stretches`,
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
	const inputNumbers = numbersIn(leg.text);
	const written = numbersIn(sentence);
	for (const n of written) {
		if (!inputNumbers.has(n)) return `writes ${n}, which its input does not`;
	}
	for (const [dim, re] of Object.entries(DIM_WORDS)) {
		if (re.test(sentence) && !leg.topDims.includes(dim)) {
			return `names ${DIM_NAMES[dim]}, which is not one of its named dimensions`;
		}
	}
	// The side by letter, not by label: the message goes on log lines, and a
	// label can carry a player's name.
	const quotes = (x: LegNumber): boolean =>
		[x.from, x.to].every((v) => [...numbersIn(v)].every((n) => written.has(n)));
	for (const dim of leg.topDims) {
		if (!DIM_WORDS[dim].test(sentence)) continue;
		const own = leg.numbers.filter((x) => x.dim === dim);
		const named = own.filter((x) => wordIn(x.name, sentence));
		const missing = (named.length > 0 ? named : own).filter((x) => !quotes(x));
		if (named.length > 0 ? missing.length > 0 : missing.length === own.length) {
			const x = missing[0];
			return `names ${x.name} without side ${x.mover.toUpperCase()}'s ${x.from} and ${x.to}`;
		}
	}
	const ends = [leg.points[0], leg.points[leg.points.length - 1]];
	for (const claim of leadClaims(sentence, input)) {
		const at = leg.points.find((pt) => pt.turn === claim.turn);
		const spoken = at ? [at] : ends;
		const holds = spoken.some((pt) => pt.aAhead === claim.aAhead);
		if (!holds) {
			return `says side ${claim.aAhead ? "A" : "B"} is ahead${at ? ` at T${at.turn}` : ""}, which the lead runs do not show`;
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
