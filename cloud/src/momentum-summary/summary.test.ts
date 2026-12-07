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
	stretchNumbers,
	stretchOpening,
	stretchRows,
	CITIES_FOUNDED_KIND,
	CITIES_LOST_KIND,
	MAX_HEADLINE_CHARS,
	MAX_HEADLINE_TURNS,
	MAX_STRETCH_LOG_ROWS,
	MAX_SENTENCE_CHARS,
	namedDims,
	numbersIn,
	reservedUsage,
	settledUsage,
	SUMMARY_TOOL_NAME,
	buildSummaryInputs,
	summaryInputFromBlob,
	writeSummary,
	type StretchNumber,
	type StretchRowSources,
	type SummaryBlob,
	type SummaryInput,
	type SummaryStretch,
} from "./summary";

// ---------- Fixtures ----------

// Scored points from T2, with each side's military power where a loss needs
// one.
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

function swingOver(
	points: MomentumPoint[],
	share: number[] = [0, 0, 0, 0, 0],
): MomentumSwing {
	const last = points.length - 1;
	return {
		startIndex: 0,
		endIndex: last,
		startTurn: points[0].turn,
		endTurn: points[last].turn,
		pStart: points[0].p,
		pEnd: points[last].p,
		share,
		leadChange: false,
	};
}

let logId = 0;
function log(
	turn: number,
	player_name: string | null,
	log_type = "LAW_ADOPTED",
	description = `row at T${turn}`,
): EventLog {
	return { log_id: logId++, log_type, turn, player_name, description };
}

const LABELS = { a: "Rome", b: "Carthage" };
const NAMES = ["alice", "bob"];

// A row the parser merged from several players' logs: no player name, and
// its owners by player id.
const merged = (
	turn: number,
	owners: number[],
	log_type: string,
	description: string,
): EventLog => ({
	...log(turn, null, log_type, description),
	player_xml_ids: owners,
});

const sources = (
	eventLogs: EventLog[],
	more: Partial<StretchRowSources> = {},
): StretchRowSources => ({
	labels: LABELS,
	playerNames: NAMES,
	playerIds: [0, 1],
	religionFounders: new Map(),
	languages: new Map(),
	eventLogs,
	numbers: [],
	...more,
});

const cityLink = (id: number, name: string): string =>
	`<color=#e3c08c><link="HELP_LINK,HELP_SELECT_CITY,${id}"><size=100%><sprite="Sprites/Crests" name="CREST_ARCHETYPE_TRADERS" tint></size> ${name}</link></color>`;

const wonderLink = (type: string, tile: number, name: string): string =>
	`<color=#e3c08c><link="HELP_LINK,HELP_IMPROVEMENT,${type},${tile}">${name}</link></color>`;

const playerLink = (id: number, name: string): string =>
	`<color=#e3c08c><link="HELP_LINK,HELP_SELECT_PLAYER,${id}">${name}</link></color>`;

const religionLink = (type: string, name: string): string =>
	`<color=#AD7E00><link="HELP_LINK,HELP_SELECT_RELIGION,${type}">${name}</link></color>`;

// ---------- The row rules ----------

describe("stretchRows", () => {
	it("keeps a side's rows under its label and the rows only the two sides logged under none, and drops tech, succession and occurrence rows (rules 1 and 2)", () => {
		const points = pointsOf([0.5, 0.6, 0.7]);
		const rows = stretchRows(
			points,
			swingOver(points),
			sources([
				log(
					3,
					"alice",
					"TEAM_DIPLOMACY",
					`Declared War on ${playerLink(1, "Carthage")}`,
				),
				log(3, "carol"),
				log(3, null),
				merged(3, [0, 1], "LAW_ADOPTED", "Adopted Slavery"),
				// Logged by a third player too: a third nation's event.
				merged(
					3,
					[0, 5],
					"TEAM_DIPLOMACY",
					`Declared War on ${playerLink(1, "Carthage")}`,
				),
				log(4, "bob", "TECH_DISCOVERED"),
				log(4, "bob", "CHARACTER_SUCCESSION"),
				log(4, "bob", "OCCURRENCE", "A Flood has started near Utica!"),
			]),
		);
		expect(rows.map((r) => [r.turn, r.kind, r.who])).toEqual([
			// Each side by its label, not its player's name.
			[3, "national diplomacy", "Rome"],
			[3, "law adopted", null],
		]);
	});

	it("keeps a row the game logs to every player under the side its text links, whoever logged it (rule 1)", () => {
		const points = pointsOf([0.5, 0.6, 0.7]);
		const theology = (id: number, name: string): string =>
			`Zoroastrian Mythology established by ${playerLink(id, name)}.`;
		const religion = (type: string, name: string): string =>
			`${religionLink(type, name)} founded in ${cityLink(3, "Utica")}`;
		const rows = stretchRows(
			points,
			swingOver(points),
			sources(
				[
					// Logged by both sides and an AI seat (player 2).
					merged(3, [0, 1, 2], "THEOLOGY_ESTABLISHED", theology(1, "Carthage")),
					merged(
						3,
						[0, 1, 2],
						"RELIGION_FOUNDED",
						religion("RELIGION_JUDAISM", "Judaism"),
					),
					// Established by the AI seat, and founded by it.
					merged(4, [0, 1, 2], "THEOLOGY_ESTABLISHED", theology(2, "Assyria")),
					merged(
						4,
						[0, 1, 2],
						"RELIGION_FOUNDED",
						religion("RELIGION_CHRISTIANITY", "Christianity"),
					),
					// Founded in a city no player held, so it has no founder.
					merged(
						4,
						[0, 1, 2],
						"RELIGION_FOUNDED",
						religion("RELIGION_ISLAM", "Islam"),
					),
				],
				{
					religionFounders: new Map([
						["RELIGION_JUDAISM", 0],
						["RELIGION_CHRISTIANITY", 2],
					]),
				},
			),
		);
		expect(rows.map((r) => [r.turn, r.kind, r.who, r.text])).toEqual([
			[3, "religion founded", "Rome", "Judaism founded in Utica"],
			[
				3,
				"theology established",
				"Carthage",
				"Zoroastrian Mythology established by Carthage.",
			],
		]);
		// The older build's link, in a stretch of its own.
		expect(
			stretchRows(
				points,
				swingOver(points),
				sources([
					merged(
						3,
						[0, 1, 2],
						"THEOLOGY_ESTABLISHED",
						`Jewish Legalism established by <link="HELP_LINK,HELP_PLAYER,0">Rome</link>.`,
					),
				]),
			).map((r) => r.who),
		).toEqual(["Rome"]);
	});

	it("writes a logged row's text with single spaces where the markup was", () => {
		const points = pointsOf([0.5, 0.6]);
		const rows = stretchRows(
			points,
			swingOver(points),
			sources(
				[
					log(
						3,
						"alice",
						"RELIGION_FOUNDED",
						`${religionLink("RELIGION_JUDAISM", "Judaism")} founded in ${cityLink(13, "Sarissa")}`,
					),
				],
				{ religionFounders: new Map([["RELIGION_JUDAISM", 0]]) },
			),
		);
		expect(rows.map((r) => r.text)).toEqual(["Judaism founded in Sarissa"]);
	});

	it("leaves out the rows at the stretch's first point, which belong to the stretch before", () => {
		const points = pointsOf([0.5, 0.6, 0.7]);
		const rows = stretchRows(
			points,
			swingOver(points),
			sources([log(2, "alice"), log(3, "alice")]),
		);
		expect(rows.map((r) => r.turn)).toEqual([3]);
	});

	it("keeps Military Power rows only in a stretch that names Military Power, for the side whose Military Power it does not quote (rule 3)", () => {
		// Side A loses 80 power at T4.
		const points = pointsOf([0.5, 0.6, 0.7], { a: [100, 100, 20] });
		const rows = (numbers: StretchNumber[]) =>
			stretchRows(points, swingOver(points), sources([], { numbers }));
		const mil = (mover: "a" | "b") =>
			number("mil", "Military Power", mover, ["100", "20"]);
		expect(rows([mil("b")])).toEqual([
			{
				kind: "military power",
				who: "Rome",
				text: "lost 80",
				turn: 4,
			},
		]);
		expect(rows([mil("a")])).toEqual([]);
		expect(rows([number("growth", "Growth", "a", ["12.0", "30.0"])])).toEqual(
			[],
		);
	});

	it("gives a side's losses over several turns one row (rule 3)", () => {
		// Side A loses 80 at T3, then 1,000 and 1,100 at T5 and T6.
		const points = pointsOf([0.5, 0.6, 0.7, 0.72, 0.75], {
			a: [3000, 2920, 2920, 1920, 820],
		});
		const numbers = [number("mil", "Military Power", "b", ["100", "120"])];
		expect(
			stretchRows(points, swingOver(points), sources([], { numbers })),
		).toEqual([
			{
				kind: "military power",
				who: "Rome",
				text: "lost 2,180",
				turn: 3,
				lastTurn: 6,
			},
		]);
	});

	it("counts each side's cities founded as one row, from its first city's turn to its last, where one side founded two more (rule 4)", () => {
		const points = pointsOf([0.5, 0.6, 0.7, 0.72, 0.75]);
		const city = (turn: number, who: string, id: number) =>
			log(turn, who, "CITY_FOUNDED", `Founded ${cityLink(id, `City ${id}`)}`);
		const rows = (logs: EventLog[]) =>
			stretchRows(points, swingOver(points), sources(logs));
		expect(
			rows([
				city(3, "alice", 1),
				city(4, "bob", 2),
				city(5, "alice", 3),
				city(5, "alice", 4),
			]),
		).toEqual([
			{
				kind: CITIES_FOUNDED_KIND,
				who: "Rome",
				text: "3",
				turn: 3,
				lastTurn: 5,
			},
			{ kind: CITIES_FOUNDED_KIND, who: "Carthage", text: "1", turn: 4 },
		]);
		// A gap of one: no count.
		expect(
			rows([city(3, "alice", 1), city(4, "bob", 2), city(5, "alice", 3)]),
		).toEqual([]);
		expect(rows([city(3, "alice", 1), city(5, "alice", 3)])).toEqual([
			{
				kind: CITIES_FOUNDED_KIND,
				who: "Rome",
				text: "2",
				turn: 3,
				lastTurn: 5,
			},
		]);
	});

	it("counts each side's cities lost from the breach rows: a side that logged one and is not the player it links lost the city (rule 4)", () => {
		const points = pointsOf([0.5, 0.6, 0.7, 0.72, 0.75]);
		const breached = (id: number, by: string): string =>
			`${cityLink(id, `City ${id}`)} breached by ${by}`;
		const rows = stretchRows(
			points,
			swingOver(points),
			sources([
				// Carthage breaches Rome's city, and both sides log it.
				merged(
					3,
					[0, 1],
					"CITY_BREACHED",
					breached(1, playerLink(1, "Carthage")),
				),
				// A third player breaches Rome's city.
				merged(4, [0, 5], "CITY_BREACHED", breached(2, playerLink(5, "Hatti"))),
				// Rebels take Rome's city, which only Rome logs.
				log(
					5,
					"alice",
					"CITY_BREACHED",
					`${cityLink(3, "City 3")} captured by <link="HELP_LINK,HELP_SELECT_TRIBE,TRIBE_REBELS">Rebels</link>`,
				),
				// Rome breaches a third player's city.
				merged(5, [0, 5], "CITY_BREACHED", breached(4, playerLink(0, "Rome"))),
				// Rome breaches Carthage's city, and each side's copy is its own row.
				log(6, "bob", "CITY_BREACHED", breached(5, playerLink(0, "Rome"))),
				log(6, "alice", "CITY_BREACHED", breached(5, playerLink(0, "Rome"))),
			]),
		);
		expect(rows).toEqual([
			{
				kind: CITIES_LOST_KIND,
				who: "Rome",
				text: "3",
				turn: 3,
				lastTurn: 5,
			},
			{ kind: CITIES_LOST_KIND, who: "Carthage", text: "1", turn: 6 },
		]);
	});

	it("keeps a wonder's row only at its completion, read off its text (rule 5)", () => {
		const points = pointsOf([0.5, 0.6, 0.7, 0.72, 0.75]);
		const colosseum = wonderLink(
			"IMPROVEMENT_COLOSSEUM",
			2053,
			"The Colosseum",
		);
		const pyramids = wonderLink("IMPROVEMENT_PYRAMIDS", 812, "The Pyramids");
		const rome = playerLink(0, "Rome");
		const carthage = playerLink(1, "Carthage");
		const rows = stretchRows(
			points,
			swingOver(points),
			sources([
				// Begun and completed in one turn.
				merged(
					3,
					[0, 1],
					"WONDER_ACTIVITY",
					`${rome} has begun construction of ${colosseum}`,
				),
				merged(
					3,
					[0, 1],
					"WONDER_ACTIVITY",
					`${colosseum} completed by ${rome}!`,
				),
				// Begun, scrapped and begun again: none of it a completion. The
				// scrapping ends in a full stop, as some saves' rows do.
				merged(
					4,
					[0, 1],
					"WONDER_ACTIVITY",
					`${carthage} has begun construction of ${pyramids}`,
				),
				merged(
					5,
					[0, 1],
					"WONDER_ACTIVITY",
					`Construction of ${pyramids} by ${carthage} has been scrapped.`,
				),
				merged(
					6,
					[0, 1],
					"WONDER_ACTIVITY",
					`${carthage} has begun construction of ${pyramids}`,
				),
			]),
		);
		expect(rows.map((r) => [r.turn, r.text])).toEqual([
			[3, "The Colosseum completed by Rome!"],
		]);
	});

	it("gives every copy of a wonder's completion to the side its text links, in any language, and drops a third player's (rules 1 and 5)", () => {
		const points = pointsOf([0.5, 0.6, 0.7]);
		const pyramids = wonderLink("IMPROVEMENT_PYRAMIDS", 812, "The Pyramids");
		const pyramiden = wonderLink("IMPROVEMENT_PYRAMIDS", 812, "Pyramiden");
		const carthage = playerLink(1, "Carthage");
		const languages = new Map([
			[0, "LANGUAGE_ENGLISH"],
			[1, "LANGUAGE_GERMAN"],
		]);
		const completed = (logs: EventLog[], known = languages) =>
			stretchRows(
				points,
				swingOver(points),
				sources(logs, { languages: known }),
			).map((r) => [r.turn, r.who, r.text]);
		// Carthage's player runs German and logs one copy; Rome's runs English
		// and logs the other with an AI seat. The English copy is kept, though
		// the German one comes first in log order.
		const copies = [
			{
				...log(
					3,
					"bob",
					"WONDER_ACTIVITY",
					`${carthage} hat den Bau der Erweiterung „${pyramiden}“ abgeschlossen!`,
				),
				player_xml_ids: [1],
			},
			merged(
				3,
				[0, 2],
				"WONDER_ACTIVITY",
				`${pyramids} completed by ${carthage}!`,
			),
		];
		const english = [[3, "Carthage", "The Pyramids completed by Carthage!"]];
		expect(completed(copies)).toEqual(english);
		// A blob that records no language reads a wonder row's language off its
		// text.
		expect(completed(copies, new Map())).toEqual(english);
		expect(
			completed([
				merged(
					3,
					[0, 1, 2],
					"WONDER_ACTIVITY",
					`${pyramids} completed by ${playerLink(2, "Assyria")}!`,
				),
			]),
		).toEqual([]);
	});

	it("keeps the English copy of a row the game logs to every player, by the language of the players that logged it (rule 7)", () => {
		const points = pointsOf([0.5, 0.6, 0.7]);
		const carthage = playerLink(1, "Carthage");
		const logs = [
			{
				...log(
					3,
					"bob",
					"THEOLOGY_ESTABLISHED",
					`Иудаизм Легализм — основана ${playerLink(1, "Карфагеном")}`,
				),
				player_xml_ids: [1],
			},
			merged(
				3,
				[0, 2],
				"THEOLOGY_ESTABLISHED",
				`Jewish Legalism established by ${carthage}`,
			),
		];
		const kept = (languages: Map<number, string>) =>
			stretchRows(points, swingOver(points), sources(logs, { languages })).map(
				(r) => r.text,
			);
		expect(
			kept(
				new Map([
					[0, "LANGUAGE_ENGLISH"],
					[1, "LANGUAGE_RUSSIAN"],
				]),
			),
		).toEqual(["Jewish Legalism established by Carthage"]);
		// A blob that records no language keeps log order.
		expect(kept(new Map())).toEqual(["Иудаизм Легализм — основана Карфагеном"]);
	});

	it("keeps diplomacy only between the two sides (rule 6)", () => {
		const points = pointsOf([0.5, 0.6, 0.7]);
		const rows = stretchRows(
			points,
			swingOver(points),
			sources([
				log(3, "alice", "TEAM_DIPLOMACY", "Declared War on the Gauls"),
				log(
					3,
					"bob",
					"TEAM_DIPLOMACY",
					`Declared War on ${playerLink(0, "Rome")}`,
				),
			]),
		);
		expect(rows.map((r) => [r.who, r.text])).toEqual([
			["Carthage", "Declared War on Rome"],
		]);
		// An older build links a player as HELP_PLAYER.
		expect(
			stretchRows(
				points,
				swingOver(points),
				sources([
					log(
						3,
						"bob",
						"TEAM_DIPLOMACY",
						`Declared War on <link="HELP_LINK,HELP_PLAYER,0">Rome</link>`,
					),
				]),
			).map((r) => r.text),
		).toEqual(["Declared War on Rome"]);
	});

	it(`keeps ${MAX_STRETCH_LOG_ROWS} logged rows, one of each kind, by kind first and then nearest the two largest single-turn moves (rule 7)`, () => {
		// T2–T12. The two largest single-turn moves land on T4 and T10.
		const points = pointsOf([
			0.5, 0.51, 0.7, 0.71, 0.72, 0.73, 0.74, 0.75, 0.55, 0.56, 0.57,
		]);
		// Bob's side founded Judaism.
		const religionFounders = new Map([["RELIGION_JUDAISM", 1]]);
		const kinds = (eventLogs: EventLog[]) =>
			stretchRows(
				points,
				swingOver(points),
				sources(eventLogs, { religionFounders }),
			).map((r) => [r.turn, r.kind]);
		// War between the two sides outranks every other kind.
		expect(
			kinds([
				log(4, "alice", "LAW_ADOPTED"),
				log(
					6,
					"alice",
					"TEAM_DIPLOMACY",
					`Declared War on ${playerLink(1, "Carthage")}`,
				),
				log(7, "alice", "LAW_ADOPTED"),
				log(
					12,
					"bob",
					"RELIGION_FOUNDED",
					`${religionLink("RELIGION_JUDAISM", "Judaism")} founded in Utica`,
				),
			]),
		).toEqual([
			[6, "national diplomacy"],
			[12, "religion founded"],
		]);
		// Of one kind, the row nearest T4 or T10, in log order on a tie.
		expect(
			kinds([
				log(7, "alice", "LAW_ADOPTED"),
				log(3, "alice", "LAW_ADOPTED"),
				log(11, "bob", "LAW_ADOPTED"),
			]),
		).toEqual([[3, "law adopted"]]);
	});

	it("keeps the declarer's row of a war, where the target logged it too (rule 7)", () => {
		const points = pointsOf([0.5, 0.6, 0.7]);
		const rows = stretchRows(
			points,
			swingOver(points),
			sources([
				log(
					3,
					"bob",
					"TEAM_DIPLOMACY",
					`${playerLink(0, "Rome")} Declared War on us`,
				),
				log(
					3,
					"alice",
					"TEAM_DIPLOMACY",
					`Declared War on ${playerLink(1, "Carthage")}`,
				),
			]),
		);
		expect(rows.map((r) => [r.who, r.text])).toEqual([
			["Rome", "Declared War on Carthage"],
		]);
		// With only the target's row, it stays.
		expect(
			stretchRows(
				points,
				swingOver(points),
				sources([
					log(
						3,
						"bob",
						"TEAM_DIPLOMACY",
						`${playerLink(0, "Rome")} Declared War on us`,
					),
				]),
			).map((r) => r.text),
		).toEqual(["Rome Declared War on us"]);
		// An older build's links, HELP_PLAYER, read the same.
		expect(
			stretchRows(
				points,
				swingOver(points),
				sources([
					log(
						3,
						"bob",
						"TEAM_DIPLOMACY",
						`<link="HELP_LINK,HELP_PLAYER,0">Rome</link> Declared War on us`,
					),
					log(
						3,
						"alice",
						"TEAM_DIPLOMACY",
						`Declared War on <link="HELP_LINK,HELP_PLAYER,1">Carthage</link>`,
					),
				]),
			).map((r) => r.text),
		).toEqual(["Declared War on Carthage"]);
	});

	it("keeps at most one row of a kind, so an event both sides logged counts once", () => {
		const points = pointsOf([0.5, 0.6, 0.7]);
		const rows = stretchRows(
			points,
			swingOver(points),
			sources([
				log(
					3,
					"alice",
					"TEAM_DIPLOMACY",
					`Made Peace with ${playerLink(1, "Carthage")}`,
				),
				log(
					3,
					"bob",
					"TEAM_DIPLOMACY",
					`Заключено состояние Мира с ${playerLink(0, "Римом")}`,
				),
				log(4, "bob", "LAW_ADOPTED", "Adopted Slavery"),
			]),
		);
		expect(rows.map((r) => r.text)).toEqual([
			"Made Peace with Carthage",
			"Adopted Slavery",
		]);
	});

	it("orders the rows by side: the side the stretch moved toward, then the other, then the rows only the two sides logged (rule 8)", () => {
		const eventLogs = [
			log(3, "bob", "LAW_ADOPTED", "Adopted Slavery"),
			log(
				4,
				"alice",
				"TEAM_DIPLOMACY",
				`Declared War on ${playerLink(1, "Carthage")}`,
			),
		];
		const order = (ps: number[], logs: EventLog[]) => {
			const points = pointsOf(ps);
			return stretchRows(points, swingOver(points), sources(logs)).map((r) => [
				r.turn,
				r.who,
			]);
		};
		// Toward Rome, then toward Carthage.
		expect(order([0.5, 0.6, 0.7], eventLogs)).toEqual([
			[4, "Rome"],
			[3, "Carthage"],
		]);
		expect(order([0.7, 0.6, 0.5], eventLogs)).toEqual([
			[3, "Carthage"],
			[4, "Rome"],
		]);
		expect(
			order(
				[0.7, 0.6, 0.5],
				[merged(3, [0, 1], "LAW_ADOPTED", "Adopted Slavery"), eventLogs[1]],
			),
		).toEqual([
			[4, "Rome"],
			[3, null],
		]);
	});
});

// ---------- The named dimensions and their numbers ----------

describe("namedDims", () => {
	const DIMS = ["growth", "orders", "science", "eco", "mil"];

	it("names the dimension with the largest share whose number moved toward the gainer too", () => {
		const points = pointsOf([0.4, 0.7]);
		// Growth's and military power's shares move toward side A, but military
		// power's number moved toward side B.
		points[1].raw = [1, 0, 0, 0, -0.2];
		const swing = swingOver(points, [0.5, 0, 0, 0, 0.8]);
		expect(namedDims(swing, points, DIMS)).toEqual(["growth"]);
		points[1].raw = [1, 0, 0, 0, 0.2];
		expect(namedDims(swing, points, DIMS)).toEqual(["mil"]);
	});
});

describe("stretchNumbers", () => {
	// sa/sb carry growth, orders, science and military power.
	function at(
		turn: number,
		sa: [number, number, number, number],
		sb: [number, number, number, number],
	): MomentumPoint {
		return { ...pointsOf([0.5])[0], turn, sa, sb };
	}
	const noYields = new Map<string, Map<number, number>>();

	it("credits a gap to the side whose change moved it more toward the gainer", () => {
		// Toward side A. Growth: A up 10, B up 3. Orders: A up 1, B down 8.
		const start = at(10, [10, 8, 0, 0], [15, 20, 0, 0]);
		const end = at(20, [20, 9, 0, 0], [18, 12, 0, 0]);
		const numbers = stretchNumbers(
			["growth", "orders"],
			start,
			end,
			noYields,
			noYields,
			1,
		);
		expect(numbers).toEqual<StretchNumber[]>([
			{
				dim: "growth",
				name: "Growth",
				mover: "a",
				from: "10.0",
				to: "20.0",
			},
			{
				dim: "orders",
				name: "Orders",
				mover: "b",
				from: "20.0",
				to: "12.0",
			},
		]);
	});

	it("splits military power by the gap relative to the two sides' mean", () => {
		// Toward side B. A loses 400 of 1,200; B gains 300 on 900. Relative to
		// the mean, A's loss moves the gap more.
		const start = at(10, [0, 0, 0, 1200], [0, 0, 0, 900]);
		const end = at(20, [0, 0, 0, 800], [0, 0, 0, 1200]);
		const [mil] = stretchNumbers(["mil"], start, end, noYields, noYields, -1);
		expect(mil).toEqual({
			dim: "mil",
			name: "Military Power",
			mover: "a",
			from: "1,200",
			to: "800",
		});
	});

	it("lists for eco the yields whose leader moved toward the gainer, each split as a gap", () => {
		const series = (rows: Record<string, [number, number]>) =>
			new Map(
				Object.entries(rows).map(([y, [t10, t20]]) => [
					y,
					new Map([
						[10, t10],
						[20, t20],
					]),
				]),
			);
		// Toward side A. A takes the Money lead by its own rise, and the Food
		// lead by B's fall. A still trails in Iron, and leads Stone throughout.
		const ya = series({
			YIELD_MONEY: [10, 30],
			YIELD_FOOD: [5, 6],
			YIELD_IRON: [1, 2],
			YIELD_STONE: [9, 9],
		});
		const yb = series({
			YIELD_MONEY: [20, 22],
			YIELD_FOOD: [10, 2],
			YIELD_IRON: [5, 5],
			YIELD_STONE: [1, 1],
		});
		const numbers = stretchNumbers(
			["eco"],
			at(10, [0, 0, 0, 0], [0, 0, 0, 0]),
			at(20, [0, 0, 0, 0], [0, 0, 0, 0]),
			ya,
			yb,
			1,
		);
		expect(numbers.map((x) => [x.name, x.mover])).toEqual([
			["Money", "a"],
			["Food", "b"],
		]);
	});
});

describe("stretchOpening", () => {
	const label = (side: "a" | "b"): string =>
		side === "a" ? "Rome" : "Carthage";

	it("writes the line, then each number under its side, with its for the one side the line names, listed first", () => {
		expect(
			stretchOpening(
				"Rome extended its lead.",
				null,
				[
					number("eco", "Iron", "b", ["58.4", "9.4"]),
					number("eco", "Food", "a", ["289.6", "400.7"]),
					number("eco", "Stone", "b", ["119.8", "119.8"]),
				],
				label,
			),
		).toBe(
			"Rome extended its lead, with its Food rising from 289.6 to 400.7, Carthage's Iron falling from 58.4 to 9.4, and Carthage's Stone going from 119.8 to 119.8.",
		);
	});

	it("names the side of every number after a line that names both sides", () => {
		expect(
			stretchOpening(
				"Rome closed the gap but Carthage stayed ahead.",
				null,
				[number("growth", "Growth", "a", ["38.0", "91.7"])],
				label,
			),
		).toBe(
			"Rome closed the gap but Carthage stayed ahead, with Rome's Growth rising from 38.0 to 91.7.",
		);
	});

	it("says again where the stretch before extended the same side's lead", () => {
		const mil = [number("mil", "Military Power", "a", ["1,070", "1,900"])];
		expect(
			stretchOpening(
				"Rome extended its lead.",
				"Rome extended its lead.",
				mil,
				label,
			),
		).toBe(
			"Rome extended its lead again, with its Military Power rising from 1,070 to 1,900.",
		);
		expect(
			stretchOpening(
				"Rome closed the gap but Carthage stayed ahead.",
				"Rome closed the gap but Carthage stayed ahead.",
				[],
				label,
			),
		).toBe("Rome closed the gap but Carthage stayed ahead.");
		expect(
			stretchOpening(
				"Rome extended its lead.",
				"Carthage extended its lead.",
				[],
				label,
			),
		).toBe("Rome extended its lead.");
	});
});

// ---------- The input ----------

// A duel the scorer accepts: side 0 pulls ahead, then side 1 catches up.
const catchUp = (player: number, turn: number): number =>
	player === 0 ? 10 + Math.min(turn, 20) : 10 + turn * 0.9;

function blobOf(
	roster: SummaryBlob["player_roster"],
	turns = 40,
	series = catchUp,
): SummaryBlob {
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
		expect(input.stretches.length).toBeGreaterThan(0);
		for (const [i, stretch] of input.stretches.entries()) {
			expect(stretch.text.startsWith(`## Stretch ${i + 1}: `)).toBe(true);
			expect(input.message).toContain(stretch.text);
		}
	});

	it("says who was ahead over each part of the game, and for how many turns", () => {
		const input = summaryInputFromBlob(
			blobOf([
				seat(0, "alice", "NATION_ROME"),
				seat(1, "bob", "NATION_CARTHAGE"),
			]),
		)!;
		expect(input.message).toContain(
			"Who was ahead, counting a new leader once it stayed ahead 5 turns: Rome from the start (21 turns), then Carthage to the end (18 turns). The lead last changed at T23.",
		);
	});

	it("says when one side was ahead for the whole game", () => {
		const input = summaryInputFromBlob(
			blobOf(
				[seat(0, "alice", "NATION_ROME"), seat(1, "bob", "NATION_CARTHAGE")],
				40,
				(player, turn) => (player === 0 ? 10 + turn * 1.5 : 10 + turn * 0.5),
			),
		)!;
		expect(input.message).toContain(
			"Who was ahead, counting a new leader once it stayed ahead 5 turns: Rome, from the start to the end (39 turns).\n",
		);
	});

	it("reads who is ahead from the lead runs, where a lead too short to count is not one", () => {
		// Side 1 falls back for T28–T30, which puts Rome ahead for three turns
		// inside Carthage's run from T23.
		const input = summaryInputFromBlob(
			blobOf(
				[seat(0, "alice", "NATION_ROME"), seat(1, "bob", "NATION_CARTHAGE")],
				40,
				(player, turn) =>
					catchUp(player, turn) -
					(player === 1 && turn >= 28 && turn <= 30 ? 15 : 0),
			),
		)!;
		expect(input.message).toContain(
			"Who was ahead, counting a new leader once it stayed ahead 5 turns: Rome from the start (21 turns), then Carthage to the end (18 turns). The lead last changed at T23.",
		);
		const stretch = input.stretches.find((l) => l.swing.endTurn === 28)!;
		expect(stretch.text).toContain("Ahead at T28: Carthage.");
		// The stretch moved toward Rome, and Carthage held the lead throughout.
		expect(stretch.text).toContain(
			"What happened: Rome closed the gap but Carthage stayed ahead, with Carthage's Orders falling from 34.3 to 20.2.",
		);
		// The next moved toward Carthage, which held the lead throughout.
		expect(
			input.stretches[input.stretches.indexOf(stretch) + 1].text,
		).toContain("What happened: Carthage extended its lead, with its ");
		const n = input.stretches.indexOf(stretch) + 1;
		const sentences = input.stretches.map((l, i) => ({
			stretch: i + 1,
			sentence: i + 1 === n ? "Rome led at T28." : "Carthage held on.",
		}));
		const checked = checkSummary(reply(sentences), input);
		expect(checked.ok ? null : checked.message).toMatch(
			new RegExp(`Stretch ${n}: says side A is ahead at T28`),
		);
	});

	it("says a stretch's lasting lead change in its What happened line", () => {
		const input = summaryInputFromBlob(
			blobOf([
				seat(0, "alice", "NATION_ROME"),
				seat(1, "bob", "NATION_CARTHAGE"),
			]),
		)!;
		const holder = input.stretches.filter(
			(stretch) => stretch.swing.startTurn < 23 && stretch.swing.endTurn >= 23,
		);
		expect(holder).toHaveLength(1);
		expect(holder[0].text).toContain(
			"What happened: Carthage took the lead at T23 and kept it to the end, with its Orders rising from 28.0 to 41.5.",
		);
		for (const stretch of input.stretches) {
			if (stretch !== holder[0])
				expect(stretch.text).not.toMatch(/took the lead/);
		}
	});

	it("says how long a lead lost later in the game lasted, as the runs count it", () => {
		// Side 1 falls back from T33, which hands the lead back to Rome.
		const input = summaryInputFromBlob(
			blobOf(
				[seat(0, "alice", "NATION_ROME"), seat(1, "bob", "NATION_CARTHAGE")],
				40,
				(player, turn) =>
					catchUp(player, turn) - (player === 1 && turn >= 33 ? 20 : 0),
			),
		)!;
		expect(input.message).toContain(
			"Who was ahead, counting a new leader once it stayed ahead 5 turns: Rome from the start (21 turns), then Carthage (10 turns), then Rome to the end (8 turns).",
		);
		// Each What happened line up to its numbers.
		const lines = input.stretches.map(
			(stretch) => stretch.text.split("\n")[2].split(", with ")[0],
		);
		expect(lines).toContain(
			"What happened: Carthage took the lead at T23 and held it for 10 turns",
		);
		expect(lines).toContain(
			"What happened: Rome took the lead at T33 and kept it to the end",
		);
	});

	it("gives a stretch its named dimensions by the panel's names, each side's numbers in its opening and the side that moved them, and no percentages", () => {
		const input = summaryInputFromBlob(
			blobOf([
				seat(0, "alice", "NATION_ROME"),
				seat(1, "bob", "NATION_CARTHAGE"),
			]),
		)!;
		const panelName: Record<string, string> = {
			growth: "Growth",
			orders: "Orders",
			science: "Science",
			mil: "Military Power",
		};
		expect(input.message).not.toMatch(/%/);
		expect(input.stretches.length).toBeGreaterThan(0);
		for (const stretch of input.stretches) {
			// The fixture has no eco yields, so eco moves nothing and is left out.
			expect(stretch.topDims).not.toContain("eco");
			expect(stretch.topDims).toHaveLength(1);
			const name = panelName[stretch.topDims[0]];
			const lines = stretch.text.split("\n");
			expect(lines.some((l) => l.startsWith("Largest change"))).toBe(false);
			expect(lines[2]).toMatch(
				new RegExp(
					`^What happened: .+, with (?:its|Rome's|Carthage's) ${name} (?:rising|falling|going) from [\\d.,-]+ to [\\d.,-]+\\.$`,
				),
			);
		}
	});
});

// ---------- The checks ----------

function stretchOf(
	startTurn: number,
	endTurn: number,
	points: { turn: number; aAhead: boolean }[],
	fields: Pick<SummaryStretch, "topDims" | "numbers" | "text">,
): SummaryStretch {
	return {
		swing: {
			startIndex: 0,
			endIndex: points.length - 1,
			startTurn,
			endTurn,
			// The checks read the lead from `points`, not from p.
			pStart: 0.5,
			pEnd: 0.5,
			share: [0, 0, 0, 0, 0],
			leadChange: false,
		},
		rows: [],
		points,
		...fields,
	};
}

const number = (
	dim: string,
	name: string,
	mover: "a" | "b",
	[from, to]: [string, string],
): StretchNumber => ({ dim, name, mover, from, to });

const STRETCH_1 = stretchOf(
	10,
	16,
	[
		{ turn: 10, aAhead: false },
		{ turn: 13, aAhead: true },
		{ turn: 16, aAhead: true },
	],
	{
		topDims: ["growth", "orders"],
		numbers: [
			number("growth", "Growth", "a", ["12.5", "30.0"]),
			number("orders", "Orders", "b", ["9.0", "4.5"]),
		],
		text: [
			"## Stretch 1: T10 to T16",
			"Ahead at T10: Carthage. Ahead at T16: Rome.",
			"Growth: Rome 12.5 to 30.0.",
			"Orders: Carthage 9.0 to 4.5.",
			"Events:",
			"- T13 to T15 cities founded: Rome: 2",
			"- T14 law adopted: Carthage: Adopted Slavery",
		].join("\n"),
	},
);
const STRETCH_2 = stretchOf(
	16,
	20,
	[
		{ turn: 16, aAhead: true },
		{ turn: 20, aAhead: false },
	],
	{
		topDims: ["mil"],
		numbers: [number("mil", "Military Power", "a", ["1,204", "600"])],
		text: [
			"## Stretch 2: T16 to T20",
			"Ahead at T16: Rome. Ahead at T20: Carthage.",
			"Military Power: Rome 1,204 to 600.",
			"Events:",
			"- T18 military power: Rome: down 604",
		].join("\n"),
	},
);

function inputOf(stretches: SummaryStretch[]): SummaryInput {
	return {
		a: { label: "Rome", playerName: "alice", nation: "Rome" },
		b: { label: "Carthage", playerName: "bob", nation: "Carthage" },
		finalTurn: 60,
		winner: "a",
		leadRunEnds: [12, 19, 60],
		stretches,
		message: [
			"Side A: Rome (player alice, playing Rome)",
			"Final turn: T60. Rome won.",
			...stretches.map((l) => l.text),
		].join("\n"),
	};
}

const INPUT = inputOf([STRETCH_1, STRETCH_2]);

const reply = (
	points: { stretch: unknown; sentence: unknown }[],
	headline: unknown = "Rome and Carthage traded the lead",
): string => JSON.stringify({ headline, points });

const GOOD = [
	{
		stretch: 1,
		sentence:
			"Rome pulled ahead, its Growth up from 12.5 to 30.0 while Carthage's Orders fell from 9.0 to 4.5.",
	},
	{
		stretch: 2,
		sentence:
			"Carthage took the lead as Rome's Military Power fell from 1,204 to 600.",
	},
];

function refusal(args: string, input = INPUT): string {
	const checked = checkSummary(args, input);
	if (checked.ok) throw new Error("expected a refusal");
	return checked.message;
}

const passes = (args: string, input = INPUT): boolean =>
	checkSummary(args, input).ok;

describe("checkSummary", () => {
	it("stores the headline and one sentence per stretch, with the stretch's turns", () => {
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

	it("stores a headline alone for a curve with no stretches", () => {
		const checked = checkSummary(reply([], "An even game"), inputOf([]));
		expect(checked).toEqual({
			ok: true,
			value: { headline: "An even game", points: [] },
		});
	});

	it("refuses a stretch that is not one of the selected stretches, a repeat, and a missing stretch", () => {
		expect(refusal(reply([GOOD[0], { stretch: 3, sentence: "x" }]))).toMatch(
			/stretch 3/,
		);
		expect(refusal(reply([GOOD[0], { ...GOOD[0] }]))).toMatch(/two sentences/);
		expect(refusal(reply([GOOD[0]]))).toMatch(/1 points for 2/);
	});

	it("refuses a number that is not in the stretch's own input", () => {
		expect(
			refusal(reply([{ stretch: 1, sentence: "Rome reached 80." }, GOOD[1]])),
		).toMatch(/Stretch 1: writes 80/);
		// 600 is in stretch 2's input and not in stretch 1's.
		expect(
			refusal(reply([{ stretch: 1, sentence: "Rome rose to 600." }, GOOD[1]])),
		).toMatch(/Stretch 1: writes 600/);
		// "1,204" is 1204, as the input writes it.
		expect(
			passes(
				reply([
					GOOD[0],
					{
						stretch: 2,
						sentence: "Rome's Military Power fell from 1204 to 600.",
					},
				]),
			),
		).toBe(true);
	});

	it("refuses a dimension that is not one of the stretch's named dimensions", () => {
		expect(
			refusal(
				reply([GOOD[0], { stretch: 2, sentence: "Growth moved Carthage." }]),
			),
		).toMatch(
			/Stretch 2: names Growth, which is not one of its named dimensions/,
		);
	});

	it("reads Military Power, military and a bare power as Military Power", () => {
		for (const sentence of [
			"Rome's Military Power held.",
			"Rome's military surged.",
			"Carthage lost power.",
		]) {
			expect(refusal(reply([{ stretch: 1, sentence }, GOOD[1]]))).toMatch(
				/Stretch 1: names Military Power/,
			);
		}
	});

	it("refuses a named dimension without the start and end values of the side that moved it", () => {
		// Growth moved by Rome: its end value alone is not enough.
		expect(
			refusal(
				reply([
					{ stretch: 1, sentence: "Rome's Growth reached 30.0." },
					GOOD[1],
				]),
			),
		).toMatch(/Stretch 1: names Growth without side A's 12.5 and 30.0/);
		// Orders moved by Carthage: its start value is missing.
		expect(
			refusal(
				reply([
					{ stretch: 1, sentence: "Carthage's Orders fell to 4.5." },
					GOOD[1],
				]),
			),
		).toMatch(/Stretch 1: names Orders without side B's 9.0 and 4.5/);
		// The input gives only the moving side's values, so the other side's
		// are numbers it does not have.
		expect(
			refusal(
				reply([
					{ stretch: 1, sentence: "Rome's Orders rose from 8.0 to 8.5." },
					GOOD[1],
				]),
			),
		).toMatch(/Stretch 1: writes 8/);
	});

	it("asks eco for every yield a sentence names, or one of the stretch's yields if it names none", () => {
		const eco = stretchOf(16, 20, STRETCH_2.points, {
			topDims: ["eco"],
			numbers: [
				number("eco", "Money", "b", ["20.0", "50.0"]),
				number("eco", "Food", "a", ["12.0", "3.0"]),
			],
			text: "## Stretch 2: T16 to T20\nMoney: Carthage 20.0 to 50.0.\nFood: Rome 12.0 to 3.0.",
		});
		const input = inputOf([STRETCH_1, eco]);
		const stretch2 = (sentence: string) =>
			reply([GOOD[0], { stretch: 2, sentence }]);
		expect(
			passes(
				stretch2("Carthage's economy grew, its Money up from 20.0 to 50.0."),
				input,
			),
		).toBe(true);
		expect(
			passes(
				stretch2("Carthage gained as Rome's Food fell from 12.0 to 3.0."),
				input,
			),
		).toBe(true);
		expect(refusal(stretch2("Carthage's economy grew."), input)).toMatch(
			/Stretch 2: names Money without side B's 20.0 and 50.0/,
		);
		expect(
			refusal(
				stretch2(
					"Carthage's Money rose from 20.0 to 50.0 and Rome's Food fell.",
				),
				input,
			),
		).toMatch(/Stretch 2: names Food without side A's 12.0 and 3.0/);
	});

	it("refuses a side said to be ahead where the curve does not show it", () => {
		// Rome holds the lead at T16.
		expect(
			refusal(
				reply([{ stretch: 1, sentence: "Carthage led at T16." }, GOOD[1]]),
			),
		).toMatch(/Stretch 1: says side B is ahead at T16/);
		// With no turn written, either end of the stretch will do: Carthage held
		// the lead at T10.
		expect(
			passes(
				reply([
					{ stretch: 1, sentence: "Carthage led, then Rome surged." },
					GOOD[1],
				]),
			),
		).toBe(true);
		// "Trailed" claims the other side was ahead.
		expect(
			passes(
				reply([{ stretch: 1, sentence: "Rome trailed at T10." }, GOOD[1]]),
			),
		).toBe(true);
		expect(
			refusal(
				reply([GOOD[0], { stretch: 2, sentence: "Rome trailed at T16." }]),
			),
		).toMatch(/Stretch 2: says side B is ahead at T16/);
	});

	it("reads a side named after a preposition as the object, not the side ahead", () => {
		// Rome holds the lead at T16.
		expect(
			passes(
				reply([
					{
						stretch: 1,
						sentence:
							"Rome gained ground on Carthage and took the lead at T16.",
					},
					GOOD[1],
				]),
			),
		).toBe(true);
		expect(
			refusal(
				reply([
					{
						stretch: 1,
						sentence:
							"Carthage gained ground on Rome and took the lead at T16.",
					},
					GOOD[1],
				]),
			),
		).toMatch(/Stretch 1: says side B is ahead at T16/);
		// A possessive after the preposition still names whose lead it is.
		expect(
			passes(
				reply([
					{ stretch: 1, sentence: "Carthage closed in on Rome's lead at T16." },
					GOOD[1],
				]),
			),
		).toBe(true);
	});

	it("reads a turn past the claim's clause, or far after it, as another thing's turn", () => {
		// Carthage held the lead at T10, and Rome at T16.
		expect(
			passes(
				reply([
					{
						stretch: 1,
						sentence: "Carthage led, and Rome founded Hippo in T16.",
					},
					GOOD[1],
				]),
			),
		).toBe(true);
		expect(
			passes(
				reply([
					{
						stretch: 1,
						sentence: "Carthage led and then Rome founded Hippo in T16.",
					},
					GOOD[1],
				]),
			),
		).toBe(true);
	});

	it("reads a lead on a dimension as no claim about the curve", () => {
		// Rome is ahead at T16 in both stretches.
		expect(
			passes(
				reply([
					{
						stretch: 1,
						sentence:
							"Carthage's Orders lead faded at T16, its Orders down from 9.0 to 4.5.",
					},
					GOOD[1],
				]),
			),
		).toBe(true);
		expect(
			passes(
				reply([
					GOOD[0],
					{
						stretch: 2,
						sentence:
							"Carthage's power lead grew from T16 as Rome's Military Power fell from 1,204 to 600.",
					},
				]),
			),
		).toBe(true);
	});

	it(`refuses a headline that writes more than ${MAX_HEADLINE_TURNS} turns`, () => {
		expect(
			passes(
				reply(
					GOOD,
					"Rome led early, took the lead for good at T16 and won on T60.",
				),
			),
		).toBe(true);
		// A turn written twice counts once.
		expect(
			passes(
				reply(
					GOOD,
					"Rome took the lead at T16, held it from T16 on and won on T60.",
				),
			),
		).toBe(true);
		expect(
			passes(
				reply(
					GOOD,
					"Rome led from T10, Carthage from T16, and Rome won on T60.",
				),
			),
		).toBe(true);
		expect(
			refusal(
				reply(
					GOOD,
					"Rome led from T10, Carthage from T16, Rome from T40, and Rome won on T60.",
				),
			),
		).toMatch(/The headline writes 4 turns, over 3/);
	});

	it("refuses an over-long headline or sentence, and a headline number the input lacks", () => {
		expect(refusal(reply(GOOD, "x".repeat(MAX_HEADLINE_CHARS + 1)))).toMatch(
			new RegExp(`headline is ${MAX_HEADLINE_CHARS + 1}`),
		);
		expect(
			refusal(
				reply([
					GOOD[0],
					{
						stretch: 2,
						sentence: `Carthage ${"x".repeat(MAX_SENTENCE_CHARS)}`,
					},
				]),
			),
		).toMatch(/Stretch 2's sentence is/);
		expect(refusal(reply(GOOD, "Rome won by 99 points"))).toMatch(
			/headline writes 99/,
		);
		expect(passes(reply(GOOD, "Rome held on to T60"))).toBe(true);
	});

	it("lets a headline write a lead run's last turn, which the input does not", () => {
		expect(
			passes(reply(GOOD, "Rome led from T13 to T19, and Rome won on T60.")),
		).toBe(true);
		expect(
			refusal(reply(GOOD, "Rome led from T13 to T21, and Rome won on T60.")),
		).toMatch(/headline writes 21/);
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
			message: "1 points for 2 stretches",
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
