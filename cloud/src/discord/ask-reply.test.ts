// The /per-ankh ask reply: the rows as the chart and the text print them, the
// chart's SVG, and the message around it. The render is passed in, so nothing
// here reaches the wasm rasterizer. The route test in
// cloud/test/integration/discord/ renders a real PNG.

import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { getSeriesColor } from "../../../src/lib/config/charts";
import { getNationChartColor } from "../../../src/lib/config/nations";
import { textWidth } from "../og-card/wrap";
import { sourceByKey } from "../query/catalog";
import type { QueryAnswer } from "../query/handlers";
import { canonicalSelection } from "../query/select";
import { InteractionSchema } from "../schemas/discord";
import { buildAskChartSvg, CHART_MAX_ROWS } from "./ask-chart";
import {
	answerRows,
	buildAnswerReply,
	CHART_FILENAME,
	type DiscordMessage,
	escapeMarkdown,
	suggestedSelection,
	textMessage,
	unsupportedMessage,
} from "./ask-reply";

const players = sourceByKey("player_summaries")!;

function answer(
	dimensions: { key: string; type: QueryAnswer["columns"][number]["type"] }[],
	rows: QueryAnswer["rows"],
): QueryAnswer {
	return {
		selection: "source=player_summaries&measure=seats",
		source: "player_summaries",
		columns: [
			...dimensions.map((d) => ({
				key: d.key,
				label: d.key,
				role: "dimension" as const,
				type: d.type,
			})),
			{ key: "value", label: "Seats", role: "measure", type: "number" },
		],
		rows,
		row_count: rows.length,
		truncated: false,
		measure: { key: "seats", label: "Seats", unit: "seat" },
	};
}

const NATION = { key: "nation", type: "enum" as const };

const nationRows = (count: number): QueryAnswer["rows"] =>
	Array.from({ length: count }, (_, i) => ({
		nation: i % 2 === 0 ? "NATION_ROME" : "NATION_EGYPT",
		value: 1000 * (count - i),
	}));

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const render = async (): Promise<Uint8Array> => PNG;

const reply = (rows: QueryAnswer["rows"], renderer = render) =>
	buildAnswerReply(
		{
			question: "Which nations are *played* most?",
			described: "Seats by nation",
			rows: answerRows(answer([NATION], rows), players),
			selection: "source=player_summaries&dim=nation&measure=seats",
			origin: "https://site.test",
		},
		renderer,
	);

// The blocks inside the message's container.
const blocks = (message: DiscordMessage) => message.components![0].components;

const blockTypes = (message: DiscordMessage): number[] =>
	blocks(message).map((b) => b.type);

const altText = (message: DiscordMessage): string | undefined =>
	blocks(message).flatMap((b) => (b.type === 12 ? b.items : []))[0]
		?.description;

const texts = (message: DiscordMessage): string[] =>
	blocks(message).flatMap((b) => (b.type === 10 ? [b.content] : []));

// The selection of a clicked button, read from the message as the route gets it.
const clicked = (message: DiscordMessage, customId: string): string | null =>
	suggestedSelection(
		v.parse(InteractionSchema, { type: 3, message }).message,
		customId,
	);

describe("answerRows", () => {
	it("names a value and formats the measure as the Explore table does", () => {
		const rows = answerRows(
			answer(
				[NATION],
				[
					{ nation: "NATION_ROME", value: 1234 },
					{ nation: "NATION_EGYPT", value: 41.26 },
				],
			),
			players,
		);
		expect(rows).toEqual([
			{
				label: "Rome",
				value: (1234).toLocaleString(),
				amount: 1234,
				nation: "NATION_ROME",
			},
			{
				label: "Egypt",
				value: "41.3",
				amount: 41.26,
				nation: "NATION_EGYPT",
			},
		]);
	});

	it("labels a value the save does not record", () => {
		const rows = answerRows(
			answer([NATION], [{ nation: null, value: 3 }]),
			players,
		);
		expect(rows[0].label).toBe("Not recorded");
	});

	it("uses a vocabulary's own label for its null row", () => {
		const rows = answerRows(
			answer(
				[{ key: "turn_order", type: "enum" }],
				[{ turn_order: null, value: 3 }],
			),
			players,
		);
		expect(rows[0].label).toBe("No turn order");
	});

	it("names a game with its save date, and one nobody named by its nation and length", () => {
		const game = (display: string | null, name: string | null) => ({
			game: display ?? name,
			game_id: "g".repeat(21),
			game_display_name: display,
			game_name: name,
			game_user_nation: "NATION_HITTITE",
			game_total_turns: 88,
			game_save_date: "2026-05-01",
			value: 1,
		});
		const rows = answerRows(
			answer(
				[{ key: "game", type: "game" }],
				[
					game("Game7", "Game12"),
					game(null, "Rome falls"),
					game(null, "Game12"),
					{
						...game(null, ""),
						game_user_nation: null,
						game_save_date: null,
					},
				],
			),
			players,
		);
		expect(rows.map((r) => [r.label, r.date])).toEqual([
			["Game7", "2026-05-01"],
			["Rome falls", "2026-05-01"],
			["Hatti - 88 turns", "2026-05-01"],
			["Turn 88", null],
		]);
	});

	it("joins several dimensions in column order", () => {
		const rows = answerRows(
			answer(
				[{ key: "player", type: "identity" }, NATION],
				[{ player: "Alice_B", nation: "NATION_ROME", value: 2 }],
			),
			players,
		);
		expect(rows[0].label).toBe("Alice_B · Rome");
	});

	it("labels a selection with no dimension with its measure", () => {
		const rows = answerRows(answer([], [{ value: 12 }]), players);
		expect(rows).toEqual([{ label: "Seats", value: "12", amount: 12 }]);
	});

	it("leaves a key column out of the row", () => {
		const base = answer([], [{ value: 8, value_game_id: "g".repeat(21) }]);
		const rows = answerRows(
			{
				...base,
				columns: [
					...base.columns,
					{
						key: "value_game_id",
						label: "Shortest game game_id",
						role: "key",
						type: "text",
					},
				],
			},
			players,
		);
		expect(rows).toEqual([{ label: "Seats", value: "8", amount: 8 }]);
	});
});

describe("buildAskChartSvg", () => {
	const bars = (svg: string): number =>
		// Every rect but the background and the two clip boxes per row.
		(svg.match(/<rect /g) ?? []).length -
		1 -
		2 * (svg.match(/<clipPath id="label-/g) ?? []).length;

	it("draws one bar per row, with its label and value", () => {
		const svg = buildAskChartSvg(
			answerRows(answer([NATION], nationRows(3)), players),
		);
		expect(bars(svg)).toBe(3);
		expect(svg).toContain(">Rome<");
		expect(svg).toContain(">Egypt<");
		expect(svg).toContain(`>${(3000).toLocaleString()}<`);
	});

	it("draws one row's label and value with no bar", () => {
		const svg = buildAskChartSvg(
			answerRows(answer([NATION], nationRows(1)), players),
		);
		expect(bars(svg)).toBe(0);
		expect(svg).toContain(">Rome<");
		expect(svg).toContain(`>${(1000).toLocaleString()}<`);
	});

	it("draws a nation's bar in its own colour when nation is the only dimension", () => {
		const svg = buildAskChartSvg(
			answerRows(answer([NATION], nationRows(2)), players),
		);
		expect(svg).toContain(getNationChartColor("NATION_ROME", 0));
		expect(svg).toContain(getNationChartColor("NATION_EGYPT", 1));
	});

	it("colours the bars by position when there is a second dimension", () => {
		const svg = buildAskChartSvg(
			answerRows(
				answer(
					[NATION, { key: "player", type: "identity" }],
					[
						{ nation: "NATION_ROME", player: "Alice", value: 2 },
						{ nation: "NATION_ROME", player: "Bob", value: 1 },
					],
				),
				players,
			),
		);
		expect(svg).toContain(getSeriesColor(0));
		expect(svg).toContain(getSeriesColor(1));
		expect(svg).not.toContain(getNationChartColor("NATION_ROME", 0));
	});

	it("draws the first rows of a longer answer", () => {
		const svg = buildAskChartSvg(
			answerRows(answer([NATION], nationRows(CHART_MAX_ROWS + 5)), players),
		);
		expect(bars(svg)).toBe(CHART_MAX_ROWS);
	});

	it("keeps the bar of an unrecorded value", () => {
		const svg = buildAskChartSvg(
			answerRows(
				answer(
					[NATION],
					[
						{ nation: null, value: 5 },
						{ nation: "NATION_ROME", value: 4 },
					],
				),
				players,
			),
		);
		expect(svg).toContain(">Not recorded<");
		expect(bars(svg)).toBe(2);
	});

	it("clips every label and value to its box, and escapes them", () => {
		const svg = buildAskChartSvg([
			{ label: "<Alice & Bob>", value: "7", amount: 7 },
			{ label: "Carol", value: "3", amount: 3 },
		]);
		expect(svg).toContain("&lt;Alice &amp; Bob&gt;");
		expect((svg.match(/clip-path="url\(#/g) ?? []).length).toBe(4);
	});

	it("draws a list of games' save dates in a column clear of the labels and bars", () => {
		const games = [
			{ label: "x".repeat(80), date: "2026-05-01", value: "2", amount: 2 },
			{ label: "Hatti - 88 turns", date: null, value: "1", amount: 1 },
		];
		const svg = buildAskChartSvg(games);
		const box = (id: string): { left: number; right: number } => {
			const [, x, width] = new RegExp(
				`<clipPath id="${id}"><rect x="([\\d.]+)" y="[\\d.]+" width="([\\d.]+)"`,
			).exec(svg)!;
			return { left: Number(x), right: Number(x) + Number(width) };
		};
		const barLeft = Number(
			new RegExp(`<rect x="([\\d.]+)"[^>]*fill="${getSeriesColor(0)}"`).exec(
				svg,
			)![1],
		);
		expect(svg).toContain(">2026-05-01<");
		expect(box("date-0").left).toBeGreaterThan(box("label-0").right);
		expect(barLeft).toBeGreaterThan(box("date-0").right);
		expect(textWidth("2026-05-01", { size: 28, weight: 400 })).toBeLessThan(
			box("date-0").right - box("date-0").left,
		);
		expect(svg).not.toContain('id="date-1"');
	});

	it("grows with the row count", () => {
		const height = (rows: number): number =>
			Number(
				/height="(\d+)"/.exec(
					buildAskChartSvg(
						answerRows(answer([NATION], nationRows(rows)), players),
					),
				)![1],
			);
		expect(height(4)).toBeGreaterThan(height(2));
	});
});

describe("buildAnswerReply", () => {
	it("sends the question, the chart, the selection in words and the link, in that order", async () => {
		const { message, chart } = await reply(nationRows(3));
		expect(chart).toBe(PNG);
		expect(message.attachments).toEqual([{ id: 0, filename: CHART_FILENAME }]);
		expect(message.flags).toBe(1 << 15);
		expect(message.components).toEqual([
			{
				type: 17,
				components: [
					{
						type: 10,
						content: "**Which nations are \\*played\\* most?**",
					},
					{
						type: 12,
						items: [
							{
								media: { url: `attachment://${CHART_FILENAME}` },
								description: [
									`Rome: ${(3000).toLocaleString()}`,
									`Egypt: ${(2000).toLocaleString()}`,
									`Rome: ${(1000).toLocaleString()}`,
								].join("\n"),
							},
						],
					},
					{ type: 10, content: "> -# *Seats by nation*" },
					{
						type: 1,
						components: [
							{
								type: 2,
								style: 5,
								label: "Open in Explore",
								url: "https://site.test/stats/explore?source=player_summaries&dim=nation&measure=seats",
							},
						],
					},
				],
			},
		]);
		expect(message.allowed_mentions).toEqual({ parse: [] });
	});

	it("sends an answer with one row as an image too", async () => {
		const { message, chart } = await reply(nationRows(1));
		expect(chart).toBe(PNG);
		expect(message.attachments).toEqual([{ id: 0, filename: CHART_FILENAME }]);
		expect(blockTypes(message)).toEqual([10, 12, 10, 1]);
		expect(altText(message)).toBe(`Rome: ${(1000).toLocaleString()}`);
	});

	it("gives the alt text the rows the chart draws and no more", async () => {
		const { message } = await reply(nationRows(CHART_MAX_ROWS + 2));
		expect(altText(message)!.split("\n")).toHaveLength(CHART_MAX_ROWS);
	});

	it("drops whole rows from alt text over Discord's limit", async () => {
		const label = "x".repeat(400);
		const { message } = await buildAnswerReply(
			{
				question: "q",
				described: "Matches",
				rows: [1, 2, 3].map((n) => ({ label, value: `${n}`, amount: n })),
				selection: "source=games&measure=matches",
				origin: "https://site.test",
			},
			render,
		);
		expect(altText(message)).toBe(`${label}: 1\n${label}: 2`);
	});

	it("names a game's save date in the alt text and the text fallback", async () => {
		const input = {
			question: "q",
			described: "Players by game",
			rows: [
				{ label: "Rome falls", date: "2026-05-01", value: "2", amount: 2 },
			],
			selection: "source=player_summaries&dim=game&measure=seats",
			origin: "https://site.test",
		};
		const drawn = await buildAnswerReply(input, render);
		expect(altText(drawn.message)).toBe("Rome falls · 2026-05-01: 2");
		const asText = await buildAnswerReply(input, async () => {
			throw new Error("resvg failed");
		});
		expect(texts(asText.message)[1]).toBe("Rome falls · 2026-05-01: 2");
	});

	it("still sends the reply, with the rows as text, when the chart fails", async () => {
		const { message, chart } = await reply(
			nationRows(CHART_MAX_ROWS + 2),
			async () => {
				throw new Error("resvg failed");
			},
		);
		expect(chart).toBeNull();
		expect(message.attachments).toBeUndefined();
		expect(blockTypes(message)).toEqual([10, 10, 10, 1]);
		const [, rows, described] = texts(message);
		expect(rows.split("\n")).toHaveLength(CHART_MAX_ROWS);
		expect(rows.split("\n")[0]).toBe(
			`Rome: ${(1000 * (CHART_MAX_ROWS + 2)).toLocaleString()}`,
		);
		expect(described).toBe("> -# *Seats by nation*");
	});

	it("says so when the answer has no rows", async () => {
		const { message, chart } = await reply([]);
		expect(chart).toBeNull();
		expect(texts(message)[1]).toBe("No games match this question.");
	});

	it("leaves out a description of the selection that does not fit", async () => {
		const { message } = await buildAnswerReply(
			{
				question: "q",
				described: "x".repeat(5000),
				rows: [],
				selection: "source=games&measure=matches",
				origin: "https://site.test",
			},
			render,
		);
		expect(texts(message)).toEqual(["**q**", "No games match this question."]);
		expect(blockTypes(message)).toEqual([10, 10, 1]);
	});

	it("escapes a name in the description of the selection", async () => {
		const { message } = await buildAnswerReply(
			{
				question: "q",
				described: "Seats, where player is *a_b*",
				rows: [],
				selection: "source=games&measure=matches",
				origin: "https://site.test",
			},
			render,
		);
		expect(texts(message)[2]).toBe("> -# *Seats, where player is \\*a\\_b\\**");
	});

	it("sends the link as text when its URL is too long for a button", async () => {
		const selection = `source=games&measure=matches&f=${"x".repeat(512)}`;
		const { message } = await buildAnswerReply(
			{
				question: "q",
				described: "Matches",
				rows: [],
				selection,
				origin: "https://site.test",
			},
			render,
		);
		expect(blockTypes(message)).toEqual([10, 10, 10, 10]);
		expect(texts(message)[3]).toBe(
			`[Open in Explore](https://site.test/stats/explore?${selection})`,
		);
	});
});

describe("message text", () => {
	it("escapes formatting, links and mentions", () => {
		expect(escapeMarkdown("_a_ *b* [c](d) <@1> `e` #f")).toBe(
			"\\_a\\_ \\*b\\* \\[c\\](d) \\<@1> \\`e\\` \\#f",
		);
	});

	it("escapes a block marker at the start of each line", () => {
		expect(escapeMarkdown("- a - b")).toBe("\\- a - b");
		expect(escapeMarkdown("1. a")).toBe("1\\. a");
		expect(escapeMarkdown("a > b\n> c\n- d")).toBe("a > b\n\\> c\n\\- d");
	});

	it("cuts a plain-text message at Discord's limit", () => {
		expect(textMessage("x".repeat(2001), "public").content).toBe(
			"x".repeat(2000),
		);
	});

	it("lists an unsupported question's suggestions as links", () => {
		const message = unsupportedMessage({
			reason: "No *weather* data.",
			suggestions: [
				{ described: "Matches by player_name", selection: "source=a" },
			],
			origin: "https://example.test",
		});
		expect(message).toEqual({
			flags: 1 << 15,
			components: [
				{
					type: 17,
					components: [
						{
							type: 10,
							content: "Explore can't answer that. No \\*weather\\* data.",
						},
						{
							type: 9,
							components: [
								{
									type: 10,
									content:
										"[Matches by player\\_name](https://example.test/stats/explore?source=a)",
								},
							],
							accessory: {
								type: 2,
								style: 2,
								label: "Show",
								custom_id: "show:0",
							},
						},
					],
				},
			],
			allowed_mentions: { parse: [] },
		});
	});

	it("leaves out a suggestion that does not fit", () => {
		const message = unsupportedMessage({
			reason: "No.",
			suggestions: [
				{ described: "x".repeat(4000), selection: "source=a" },
				{ described: "Matches", selection: "source=b" },
			],
			origin: "https://example.test",
		});
		expect(blocks(message)).toHaveLength(2);
		expect(clicked(message, "show:0")).toBeNull();
		expect(clicked(message, "show:1")).toBe("source=b");
	});

	it("reads back the selection beside the clicked button", () => {
		const canonical = canonicalSelection({
			source: "player_summaries",
			dimensions: ["nation"],
			measure: "seats",
			share: [],
			ofTotal: false,
			filters: [{ key: "player", op: "in", values: ["a (b)?", "c"] }],
			sort: "measure_asc",
			limit: 5,
		});
		const message = unsupportedMessage({
			reason: "No.",
			suggestions: [
				{ described: "Matches", selection: "source=a" },
				{ described: "Matches (all) [x]", selection: canonical },
			],
			origin: "https://example.test",
		});
		expect(clicked(message, "show:1")).toBe(canonical);
		expect(clicked(message, "show:2")).toBeNull();
		expect(clicked(message, "other")).toBeNull();
		expect(suggestedSelection(undefined, "show:0")).toBeNull();
	});

	it("flags only an ephemeral message, and never allows a mention", () => {
		expect(textMessage("x", "ephemeral")).toEqual({
			content: "x",
			flags: 64,
			allowed_mentions: { parse: [] },
		});
		expect(textMessage("x", "public")).toEqual({
			content: "x",
			allowed_mentions: { parse: [] },
		});
	});
});
