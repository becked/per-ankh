// The momentum summary's pure half (issue #406): the row rules, the input
// builder, the checks on a reply, and one attempt with the model stubbed.
// What the model writes is the eval's question (scripts/eval-momentum-summary.ts);
// what is pinned here is what the Worker does with it.
import { describe, expect, it } from "vitest";
import type { EventLog } from "../../../src/lib/types/EventLog";
import type { MomentumPoint } from "../momentum";
import type { MomentumSwing } from "../momentum-swings";
import {
	checkSummary,
	legRows,
	MAX_HEADLINE_CHARS,
	MAX_LEG_LOG_ROWS,
	MAX_SENTENCE_CHARS,
	numbersIn,
	reservedUsage,
	settledUsage,
	SUMMARY_TOOL_NAME,
	buildSummaryInputs,
	summaryInputFromBlob,
	writeSummary,
	type SummaryBlob,
	type SummaryInput,
	type SummaryLeg,
} from "./summary";

// ---------- Fixtures ----------

// Scored points from T2, with each side's military power where a battle
// needs one.
function pointsOf(
	ps: readonly number[],
	power: { a?: readonly number[]; b?: readonly number[] } = {},
): MomentumPoint[] {
	return ps.map((p, i) => ({
		turn: i + 2,
		p,
		lv: [0, 0, 0, 0, 0],
		ch: [0, 0, 0, 0, 0],
		raw: [0, 0, 0, 0, 0],
		sa: [0, 0, 0, power.a?.[i] ?? 100],
		sb: [0, 0, 0, power.b?.[i] ?? 100],
	}));
}

function swingOver(points: MomentumPoint[]): MomentumSwing {
	const last = points.length - 1;
	return {
		startIndex: 0,
		endIndex: last,
		startTurn: points[0].turn,
		endTurn: points[last].turn,
		pStart: points[0].p,
		pEnd: points[last].p,
		share: [0, 0, 0, 0, 0],
		leadChange: false,
	};
}

let logId = 0;
function log(
	turn: number,
	player_name: string | null,
	log_type = "LAW_ADOPTED",
): EventLog {
	return {
		log_id: logId++,
		log_type,
		turn,
		player_name,
		description: `row at T${turn}`,
	};
}

const LABELS = { a: "Rome", b: "Carthage" };
const NAMES = ["alice", "bob"];

// ---------- The row rules ----------

describe("legRows", () => {
	it("keeps only the two sides' rows, and drops their tech rows (rules 1 and 2)", () => {
		const points = pointsOf([0.5, 0.6, 0.7]);
		const rows = legRows(points, swingOver(points), LABELS, NAMES, [
			log(3, "alice"),
			log(3, "carol"),
			log(3, null),
			log(4, "bob", "TECH_DISCOVERED"),
			log(4, "bob", "CITY_FOUNDED"),
		]);
		expect(rows.map((r) => [r.turn, r.kind, r.who])).toEqual([
			[3, "law", "alice"],
			[4, "city", "bob"],
		]);
	});

	it("leaves out the rows at the leg's first point, which belong to the leg before", () => {
		const points = pointsOf([0.5, 0.6, 0.7]);
		const rows = legRows(points, swingOver(points), LABELS, NAMES, [
			log(2, "alice"),
			log(3, "alice"),
		]);
		expect(rows.map((r) => r.turn)).toEqual([3]);
	});

	it(`caps logged rows at ${MAX_LEG_LOG_ROWS}, nearest the two largest single-turn moves (rule 4), and keeps every battle (rule 3)`, () => {
		// T2–T12. The two largest single-turn moves land on T4 and T10. Side
		// A's army is destroyed on T7, the farthest turn from both.
		const points = pointsOf(
			[0.5, 0.51, 0.7, 0.71, 0.72, 0.73, 0.74, 0.75, 0.55, 0.56, 0.57],
			{ a: [100, 100, 100, 100, 100, 20, 20, 20, 20, 20, 20] },
		);
		const turns = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
		const rows = legRows(
			points,
			swingOver(points),
			LABELS,
			NAMES,
			turns.map((t) => log(t, "alice")),
		);
		const logged = rows.filter((r) => r.kind !== "battle");
		expect(logged).toHaveLength(MAX_LEG_LOG_ROWS);
		// Two turns from either move: T6, T8 and T12, in log order, so T12 is
		// the one dropped beside T7 (three turns from both).
		expect(logged.map((r) => r.turn)).toEqual([3, 4, 5, 6, 8, 9, 10, 11]);
		expect(rows.filter((r) => r.kind === "battle")).toEqual([
			{
				kind: "battle",
				who: "Rome",
				text: "army destroyed (-80 power)",
				turn: 7,
			},
		]);
	});
});

// ---------- The input ----------

// A duel the scorer accepts: side 0 pulls ahead, then side 1 catches up.
function blobOf(roster: SummaryBlob["player_roster"], turns = 40): SummaryBlob {
	const series = (player: number, turn: number): number =>
		player === 0 ? 10 + Math.min(turn, 20) : 10 + turn * 0.9;
	const yields = ["YIELD_GROWTH", "YIELD_ORDERS", "YIELD_SCIENCE"];
	return {
		player_roster: roster,
		game_details: { total_turns: turns },
		match_metadata: {
			winner: { winner_player_xml_id: 1, winner_team_id: null },
		},
		yield_history: [0, 1].flatMap((player_id) =>
			yields.map((yield_type) => ({
				player_id,
				yield_type,
				data: Array.from({ length: turns - 1 }, (_, i) => ({
					turn: i + 2,
					rate: series(player_id, i + 2),
				})),
			})),
		),
		player_history: [0, 1].map((player_id) => ({
			player_id,
			history: Array.from({ length: turns - 1 }, (_, i) => ({
				turn: i + 2,
				military_power: 50 + 5 * series(player_id, i + 2),
			})),
		})),
		event_logs: [],
	};
}

const seat = (
	player_index: number,
	player_name: string,
	nation: string,
	is_human = true,
) => ({ player_index, player_name, nation, is_human, team_id: null });

describe("summaryInputFromBlob", () => {
	it("builds no input unless exactly two players are human", () => {
		expect(
			summaryInputFromBlob(
				blobOf([
					seat(0, "alice", "NATION_ROME"),
					seat(1, "bob", "NATION_CARTHAGE"),
					seat(2, "carol", "NATION_PERSIA"),
				]),
			),
		).toBeNull();
	});

	it("builds no input for a curve the scorer refuses", () => {
		const short = blobOf(
			[seat(0, "alice", "NATION_ROME"), seat(1, "bob", "NATION_CARTHAGE")],
			8,
		);
		expect(summaryInputFromBlob(short)).toBeNull();
	});

	it("labels the sides as the panel does, AI seats included, and names the recorded winner", () => {
		const input = summaryInputFromBlob(
			blobOf([
				seat(0, "alice", "NATION_ROME"),
				seat(1, "bob", "NATION_CARTHAGE"),
				seat(2, "", "NATION_ROME", false),
			]),
		)!;
		expect(input.a.label).toBe("Rome (alice)");
		expect(input.b.label).toBe("Carthage");
		expect(input.winner).toBe("b");
		expect(input.message).toContain("Carthage won.");
		expect(input.legs.length).toBeGreaterThan(0);
		for (const [i, leg] of input.legs.entries()) {
			expect(leg.text.startsWith(`## Turning point ${i + 1}: `)).toBe(true);
			expect(input.message).toContain(leg.text);
		}
	});

	it("gives a leg its two largest changes by the game's names, their numbers, and no percentages", () => {
		const input = summaryInputFromBlob(
			blobOf([
				seat(0, "alice", "NATION_ROME"),
				seat(1, "bob", "NATION_CARTHAGE"),
			]),
		)!;
		const gameName: Record<string, string> = {
			growth: "Growth",
			orders: "Orders",
			science: "Science",
			mil: "military power",
		};
		expect(input.message).not.toMatch(/%/);
		expect(input.legs.length).toBeGreaterThan(0);
		for (const leg of input.legs) {
			// The fixture has no eco yields, so eco moves nothing and is left out.
			expect(leg.topDims).not.toContain("eco");
			const names = leg.topDims.map((d) => gameName[d]);
			const lines = leg.text.split("\n");
			expect(
				lines.find((l) => l.startsWith("Largest changes toward ")),
			).toMatch(new RegExp(`: ${names.join(", then ")}\\.$`));
			const numbers = lines.filter((l) => l.startsWith("Numbers at"));
			expect(numbers).toHaveLength(2);
			for (const line of numbers) {
				const labels = [
					...line.matchAll(/(Growth|Orders|Science|military power) \d/g),
				].map((m) => m[1]);
				expect(new Set(labels)).toEqual(new Set(names));
			}
		}
	});
});

// ---------- The checks ----------

function legOf(
	startTurn: number,
	endTurn: number,
	points: { turn: number; p: number }[],
	topDims: string[],
	text: string,
): SummaryLeg {
	return {
		swing: {
			startIndex: 0,
			endIndex: points.length - 1,
			startTurn,
			endTurn,
			pStart: points[0].p,
			pEnd: points[points.length - 1].p,
			share: [0, 0, 0, 0, 0],
			leadChange: false,
		},
		rows: [],
		points,
		topDims,
		text,
	};
}

const LEG_1 = legOf(
	10,
	16,
	[
		{ turn: 10, p: 0.42 },
		{ turn: 13, p: 0.55 },
		{ turn: 16, p: 0.71 },
	],
	["growth", "orders"],
	"## Turning point 1: T10 to T16\nCurve: Rome 42% to 71%, Carthage 58% to 29%. A move of 29 points toward Rome.\nNumbers at T10: Rome growth 12.5, power 1,204",
);
const LEG_2 = legOf(
	16,
	20,
	[
		{ turn: 16, p: 0.71 },
		{ turn: 20, p: 0.45 },
	],
	["mil"],
	"## Turning point 2: T16 to T20\nCurve: Rome 71% to 45%, Carthage 29% to 55%. A move of 26 points toward Carthage.",
);

function inputOf(legs: SummaryLeg[]): SummaryInput {
	return {
		a: { label: "Rome", playerName: "alice", nation: "Rome" },
		b: { label: "Carthage", playerName: "bob", nation: "Carthage" },
		finalTurn: 60,
		winner: "a",
		legs,
		message: [
			"Side A: Rome (player alice, playing Rome)",
			"Final turn: T60. Rome won.",
			...legs.map((l) => l.text),
		].join("\n"),
	};
}

const INPUT = inputOf([LEG_1, LEG_2]);

const reply = (
	points: { leg: unknown; sentence: unknown }[],
	headline: unknown = "Rome and Carthage traded the lead",
): string => JSON.stringify({ headline, points });

const GOOD = [
	{ leg: 1, sentence: "Growth and orders carried Rome from 42% to 71%." },
	{
		leg: 2,
		sentence: "Carthage took the lead as military swung the curve 26 points.",
	},
];

function refusal(args: string, input = INPUT): string {
	const checked = checkSummary(args, input);
	if (checked.ok) throw new Error("expected a refusal");
	return checked.message;
}

describe("checkSummary", () => {
	it("stores the headline and one sentence per leg, with the leg's turns", () => {
		const checked = checkSummary(reply([GOOD[1], GOOD[0]]), INPUT);
		expect(checked).toEqual({
			ok: true,
			value: {
				headline: "Rome and Carthage traded the lead",
				points: [
					{ start_turn: 10, end_turn: 16, sentence: GOOD[0].sentence },
					{ start_turn: 16, end_turn: 20, sentence: GOOD[1].sentence },
				],
			},
		});
	});

	it("stores a headline alone for a curve with no turning points", () => {
		const checked = checkSummary(reply([], "An even game"), inputOf([]));
		expect(checked).toEqual({
			ok: true,
			value: { headline: "An even game", points: [] },
		});
	});

	it("refuses a leg that is not one of the selected legs, a repeat, and a missing leg", () => {
		expect(refusal(reply([GOOD[0], { leg: 3, sentence: "x" }]))).toMatch(
			/leg 3/,
		);
		expect(refusal(reply([GOOD[0], { ...GOOD[0] }]))).toMatch(/two sentences/);
		expect(refusal(reply([GOOD[0]]))).toMatch(/1 points for 2/);
	});

	it("refuses a number that is not in the leg's own input", () => {
		expect(
			refusal(reply([{ leg: 1, sentence: "Rome reached 80%." }, GOOD[1]])),
		).toMatch(/Leg 1: writes 80/);
		// 45 is in leg 2's input and not in leg 1's.
		expect(
			refusal(reply([{ leg: 1, sentence: "Rome rose from 45%." }, GOOD[1]])),
		).toMatch(/Leg 1: writes 45/);
		// "1,204" is 1204, as the input writes it.
		expect(
			checkSummary(
				reply([{ leg: 1, sentence: "Rome's power stood at 1204." }, GOOD[1]]),
				inputOf([{ ...LEG_1, topDims: ["mil"] }, LEG_2]),
			).ok,
		).toBe(true);
	});

	it("refuses a dimension that is not one of the leg's two largest contributors", () => {
		expect(
			refusal(reply([GOOD[0], { leg: 2, sentence: "Growth moved Carthage." }])),
		).toMatch(/Leg 2: names growth/);
	});

	it("refuses a side said to be ahead where the curve does not show it", () => {
		// At T16 Rome is at 71%.
		expect(
			refusal(reply([{ leg: 1, sentence: "Carthage led at T16." }, GOOD[1]])),
		).toMatch(/Leg 1: says side B is ahead at T16/);
		// With no turn written, either end of the leg will do: Carthage led at
		// T10 (42% for Rome).
		expect(
			checkSummary(
				reply([
					{ leg: 1, sentence: "Carthage led, then Rome surged." },
					GOOD[1],
				]),
				INPUT,
			).ok,
		).toBe(true);
		// "Trailed" claims the other side was ahead.
		expect(
			checkSummary(
				reply([{ leg: 1, sentence: "Rome trailed at T10." }, GOOD[1]]),
				INPUT,
			).ok,
		).toBe(true);
		expect(
			refusal(reply([GOOD[0], { leg: 2, sentence: "Rome trailed at T16." }])),
		).toMatch(/Leg 2: says side B is ahead at T16/);
	});

	it("reads a turn past the claim's clause, or far after it, as another thing's turn", () => {
		// Carthage led at T10 (42% for Rome) and trailed at T16 (71%).
		expect(
			checkSummary(
				reply([
					{ leg: 1, sentence: "Carthage led, and Rome founded Hippo in T16." },
					GOOD[1],
				]),
				INPUT,
			).ok,
		).toBe(true);
		expect(
			checkSummary(
				reply([
					{
						leg: 1,
						sentence: "Carthage led and then Rome founded Hippo in T16.",
					},
					GOOD[1],
				]),
				INPUT,
			).ok,
		).toBe(true);
	});

	it("reads power in a battle as no dimension, and military as one", () => {
		expect(
			checkSummary(
				reply([
					{
						leg: 1,
						sentence:
							"Growth and orders carried Rome from 42% to 71%, and Carthage lost an army of 1,204 power.",
					},
					GOOD[1],
				]),
				INPUT,
			).ok,
		).toBe(true);
		expect(
			refusal(
				reply([{ leg: 1, sentence: "Rome's military surged." }, GOOD[1]]),
			),
		).toMatch(/Leg 1: names military/);
	});

	it("reads a lead on a dimension as no claim about the curve", () => {
		expect(
			checkSummary(
				reply([
					{ leg: 1, sentence: "Carthage's growth lead faded at T16." },
					GOOD[1],
				]),
				INPUT,
			).ok,
		).toBe(true);
	});

	it("refuses an over-long headline or sentence, and a headline number the input lacks", () => {
		expect(refusal(reply(GOOD, "x".repeat(MAX_HEADLINE_CHARS + 1)))).toMatch(
			new RegExp(`headline is ${MAX_HEADLINE_CHARS + 1}`),
		);
		expect(
			refusal(
				reply([
					GOOD[0],
					{ leg: 2, sentence: `Carthage ${"x".repeat(MAX_SENTENCE_CHARS)}` },
				]),
			),
		).toMatch(/Leg 2's sentence is/);
		expect(refusal(reply(GOOD, "Rome won by 99 points"))).toMatch(
			/headline writes 99/,
		);
		expect(checkSummary(reply(GOOD, "Rome held on to T60"), INPUT).ok).toBe(
			true,
		);
	});

	it("refuses arguments that are not the tool's shape", () => {
		expect(refusal("not json")).toMatch(/not valid JSON/);
		expect(refusal(reply(GOOD, ""))).toMatch(/No headline/);
		expect(refusal(JSON.stringify({ headline: "x", points: "y" }))).toMatch(
			/must be a list/,
		);
	});
});

describe("numbersIn", () => {
	it("reads grouped, decimal and signed numbers as the same number", () => {
		expect([
			...numbersIn("T38–T44: +1,204 vs −30 power, 4.50 and 42%."),
		]).toEqual(["38", "44", "1204", "30", "4.5", "42"]);
	});
});

// ---------- One attempt ----------

function toolReply(args: string, name = SUMMARY_TOOL_NAME): unknown {
	return {
		choices: [
			{
				message: {
					role: "assistant",
					content: null,
					tool_calls: [
						{
							id: "call_0",
							type: "function",
							function: { name, arguments: args },
						},
					],
				},
			},
		],
		usage: {
			prompt_tokens: 3000,
			completion_tokens: 200,
			prompt_tokens_details: { cached_tokens: 1000 },
		},
	};
}

describe("writeSummary", () => {
	it("makes one call and stores a reply that passes the checks", async () => {
		const calls: unknown[] = [];
		const outcome = await writeSummary(INPUT, {
			callModel: async (inputs) => {
				calls.push(inputs);
				return toolReply(reply(GOOD));
			},
		});
		expect(calls).toHaveLength(1);
		expect(outcome.kind).toBe("done");
		expect(outcome.usage).toEqual({
			inputTokens: 3000,
			cachedInputTokens: 1000,
			outputTokens: 200,
		});
	});

	it("fails a reply that does not call the tool, or that fails a check", async () => {
		const wrongTool = await writeSummary(INPUT, {
			callModel: async () => toolReply(reply(GOOD), "answer"),
		});
		expect(wrongTool).toMatchObject({ kind: "failed" });
		const failed = await writeSummary(INPUT, {
			callModel: async () => toolReply(reply([GOOD[0]])),
		});
		expect(failed).toMatchObject({
			kind: "failed",
			message: "1 points for 2 turning points",
		});
		const unreadable = await writeSummary(INPUT, {
			callModel: async () => ({}),
		});
		expect(unreadable).toMatchObject({ kind: "failed", usage: null });
	});

	it("lets a model call that throws propagate", async () => {
		await expect(
			writeSummary(INPUT, {
				callModel: async () => {
					throw new Error("down");
				},
			}),
		).rejects.toThrow("down");
	});
});

describe("reservedUsage and settledUsage", () => {
	it("reserves at least a token per byte of the request and the output cap", () => {
		const inputs = buildSummaryInputs(INPUT, "none");
		const reserved = reservedUsage(inputs);
		expect(reserved.inputTokens).toBeGreaterThan(
			new TextEncoder().encode(INPUT.message).length,
		);
		expect(reserved.outputTokens).toBe(inputs.max_tokens);
		expect(reserved.cachedInputTokens).toBe(0);
	});

	it("keeps the reservation when the reply reported no input tokens, and clamps cached tokens", () => {
		const reserved = {
			inputTokens: 9000,
			cachedInputTokens: 0,
			outputTokens: 2048,
		};
		expect(settledUsage(null, reserved)).toBe(reserved);
		expect(
			settledUsage(
				{ inputTokens: 0, cachedInputTokens: 0, outputTokens: 10 },
				reserved,
			),
		).toBe(reserved);
		expect(
			settledUsage(
				{ inputTokens: 100, cachedInputTokens: 500, outputTokens: 10 },
				reserved,
			),
		).toEqual({ inputTokens: 100, cachedInputTokens: 100, outputTokens: 10 });
	});
});
