// What the Discord bot sends for a /per-ankh ask command or a click on a
// suggestion's Show button (issue #520): the messages for an answer and for a
// refusal, and the reading of a clicked suggestion. Pure apart from the chart
// render, which the caller passes in.
//
// An answer to a question is one container of Discord's message components: the
// question as asked, a chart of the top rows, the question as the model read it
// (describeDraft, the sentence the Explore input shows), and a link to the full
// table on Explore. A shown suggestion's answer is headed by its selection in
// words instead. Labels and number formats are the Explore table's own
// (src/lib/query/value-labels.ts).

import {
	escapeLineStart,
	INLINE_SPECIAL,
} from "../../../src/lib/articles/markdown";
import {
	ASK_UNSUPPORTED_LEAD,
	NO_ROWS_MESSAGE,
	NOT_RECORDED_LABEL,
} from "../../../src/lib/query/copy";
import {
	cellLabel,
	formatMeasure,
	gameDate,
	rosterFor,
} from "../../../src/lib/query/value-labels";
import { logError } from "../log";
import type { QuerySource } from "../query/catalog";
import type { QueryAnswer } from "../query/handlers";
import type { Interaction } from "../schemas/discord";
import { buildAskChartSvg, CHART_MAX_ROWS, type ChartRow } from "./ask-chart";

// Discord's message flag for a reply only the invoking user sees.
const EPHEMERAL = 64;

// Discord's message flag for a message built from components. Discord refuses
// `content` and `embeds` on a message that has it, and the flag can't be taken
// off again.
const IS_COMPONENTS_V2 = 1 << 15;

// Discord's component type numbers, and the button styles: one that sends the
// bot an interaction, and one that opens a URL.
const ACTION_ROW = 1;
const BUTTON = 2;
const SECTION = 9;
const TEXT_DISPLAY = 10;
const MEDIA_GALLERY = 12;
const CONTAINER = 17;
const SECONDARY_STYLE = 2;
const LINK_STYLE = 5;

// Discord's ceiling on a message's plain text.
const CONTENT_MAX = 2000;

// Discord's ceiling on the text of all of a message's text components together.
const TEXT_MAX = 4000;

// Discord's ceiling on a button's URL. A selection with many filter values can
// pass it, and its link is then sent as text.
const BUTTON_URL_MAX = 512;

// Discord's ceiling on an image's alt text.
const ALT_TEXT_MAX = 1024;

const LINK_LABEL = "Open in Explore";
const SHOW_LABEL = "Show";

// A Show button's custom_id is this and the suggestion's position. Discord caps
// the id at 100 characters, which a selection can pass, so the selection is
// read from the link beside the button (suggestedSelection).
const SHOW_ID_PREFIX = "show:";

export const CHART_FILENAME = "chart.png";

interface TextDisplay {
	type: typeof TEXT_DISPLAY;
	content: string;
}

type ContainerChild =
	| TextDisplay
	| {
			type: typeof SECTION;
			components: TextDisplay[];
			accessory: {
				type: typeof BUTTON;
				style: typeof SECONDARY_STYLE;
				label: string;
				custom_id: string;
			};
	  }
	| {
			type: typeof MEDIA_GALLERY;
			// `description` is the image's alt text.
			items: { media: { url: string }; description: string }[];
	  }
	| {
			type: typeof ACTION_ROW;
			components: {
				type: typeof BUTTON;
				style: typeof LINK_STYLE;
				label: string;
				url: string;
			}[];
	  };

const textDisplay = (content: string): TextDisplay => ({
	type: TEXT_DISPLAY,
	content,
});

// The body of a message create or edit. `allowed_mentions` is always the
// empty parse list, so no text the bot sends can ping a user or a role.
export interface DiscordMessage {
	content?: string;
	components?: { type: typeof CONTAINER; components: ContainerChild[] }[];
	flags?: number;
	attachments?: { id: number; filename: string }[];
	allowed_mentions: { parse: [] };
}

// A plain-text message: a refusal, or a notice. It can carry the model's text,
// which has no character limit of its own, and Discord refuses a message over the
// ceiling, so the text is cut there.
export function textMessage(
	content: string,
	visibility: "ephemeral" | "public",
): DiscordMessage {
	return {
		content: content.slice(0, CONTENT_MAX),
		...(visibility === "ephemeral" ? { flags: EPHEMERAL } : {}),
		allowed_mentions: { parse: [] },
	};
}

// Text from a question, a save or the model, with the characters Discord
// reads as formatting, a masked link, a spoiler or a `<@id>` mention escaped.
// The inline set and the line-start markers are the ones the article export
// escapes for CommonMark (src/lib/articles/markdown.ts). A bare URL still
// becomes a link, and `@everyone` is stopped by allowed_mentions, not here.
// The model's text can span lines, so each line's start is escaped.
export function escapeMarkdown(value: string): string {
	return value
		.replace(INLINE_SPECIAL, "\\$&")
		.split("\n")
		.map(escapeLineStart)
		.join("\n");
}

const exploreUrl = (origin: string, selection: string): string =>
	`${origin}/stats/explore?${selection}`;

// A message of one container, from the blocks inside it.
const containerMessage = (components: ContainerChild[]): DiscordMessage => ({
	flags: IS_COMPONENTS_V2,
	components: [{ type: CONTAINER, components }],
	allowed_mentions: { parse: [] },
});

// The refusal of an unsupported question: the model's reason, then each
// suggestion as a link that reads as the selection in words, with a Show button
// beside it that has the bot post the answer. The words are not the button's
// label, because Discord caps a label at 80 characters. A suggestion that does
// not fit under the text ceiling is left out whole.
export function unsupportedMessage(input: {
	reason: string;
	suggestions: readonly { described: string; selection: string }[];
	origin: string;
}): DiscordMessage {
	const lead = `${ASK_UNSUPPORTED_LEAD} ${escapeMarkdown(input.reason)}`.slice(
		0,
		CONTENT_MAX,
	);
	let room = TEXT_MAX - lead.length;
	const sections: ContainerChild[] = [];
	input.suggestions.forEach((s, i) => {
		const link = `[${escapeMarkdown(s.described)}](${exploreUrl(input.origin, s.selection)})`;
		if (link.length > room) return;
		room -= link.length;
		sections.push({
			type: SECTION,
			components: [textDisplay(link)],
			accessory: {
				type: BUTTON,
				style: SECONDARY_STYLE,
				label: SHOW_LABEL,
				custom_id: `${SHOW_ID_PREFIX}${i}`,
			},
		});
	});
	return sections.length > 0
		? containerMessage([textDisplay(lead), ...sections])
		: textMessage(lead, "public");
}

// The selection a clicked Show button stands for, from the link beside it in
// the message Discord sends with the click. Null when the button is not a Show
// button or its link is not there. A canonical selection has no parenthesis,
// so the last one closes the link.
export function suggestedSelection(
	message: Interaction["message"],
	customId: string,
): string | null {
	if (!customId.startsWith(SHOW_ID_PREFIX)) return null;
	const section = message?.components
		?.flatMap((container) => container.components ?? [])
		.find((block) => block.accessory?.custom_id === customId);
	const link = section?.components?.[0]?.content;
	return link?.match(/\/stats\/explore\?([^()\s]+)\)$/)?.[1] ?? null;
}

// An answer's rows as the chart and the text fallback print them. A row's
// label is its dimension values joined in column order. A selection with no
// dimension returns one total, labelled with its measure.
export function answerRows(
	answer: QueryAnswer,
	source: QuerySource,
): ChartRow[] {
	const dimensions = answer.columns
		.filter((c) => c.role === "dimension")
		.map((column) => {
			const vocabulary = source.dimensions.find(
				(d) => d.key === column.key,
			)?.vocabulary;
			// An identity column's name arrives on the row, so no served roster
			// is needed here.
			return { column, vocabulary, vocab: rosterFor(vocabulary) };
		});
	// With a second dimension a nation has several rows, and its colour would
	// not tell them apart.
	const nationKey =
		dimensions.length === 1 && dimensions[0].vocabulary === "nation"
			? dimensions[0].column.key
			: null;
	const gameColumn = dimensions.find((d) => d.column.type === "game")?.column;
	const measure = answer.columns.find((c) => c.role === "measure");
	return answer.rows.map((row) => {
		const raw = measure ? row[measure.key] : null;
		const amount = raw === null ? null : Number(raw);
		return {
			label:
				dimensions.length === 0
					? answer.measure.label
					: dimensions
							.map(({ column, vocab }) =>
								cellLabel(row, column, vocab, NOT_RECORDED_LABEL),
							)
							.join(" · "),
			...(gameColumn ? { date: gameDate(row, gameColumn) } : {}),
			value: formatMeasure(raw),
			amount: amount !== null && Number.isFinite(amount) ? amount : null,
			...(nationKey === null
				? {}
				: { nation: row[nationKey] as string | null }),
		};
	});
}

// The message's text parts in the order they are sent, less any that does not
// fit under Discord's ceiling. Room goes to the link first, then the rows,
// then the selection in words.
function fitText(parts: {
	heading: string;
	rows: string | null;
	described: string | null;
	link: string | null;
}): {
	heading: string;
	rows: string | null;
	described: string | null;
	link: string | null;
} {
	let room = TEXT_MAX - parts.heading.length;
	const fit = (part: string | null): string | null => {
		if (part === null || part.length > room) return null;
		room -= part.length;
		return part;
	};
	const link = fit(parts.link);
	const rows = fit(parts.rows);
	const described = fit(parts.described);
	return { heading: parts.heading, rows, described, link };
}

// What a row stands for, where the text has no columns.
function rowName(row: ChartRow): string {
	return row.date == null ? row.label : `${row.label} · ${row.date}`;
}

// The chart's rows as its alt text, which Discord reads as plain text, so
// nothing in it is escaped. Rows past the ceiling are dropped whole, so that no
// value is cut short.
function chartAltText(rows: readonly ChartRow[]): string {
	const lines = rows
		.slice(0, CHART_MAX_ROWS)
		.map((row) => `${rowName(row)}: ${row.value}`);
	while (lines.join("\n").length > ALT_TEXT_MAX) lines.pop();
	return lines.join("\n");
}

export interface AnswerReply {
	message: DiscordMessage;
	// The chart's PNG, attached as CHART_FILENAME. Null when the answer is sent
	// as text.
	chart: Uint8Array | null;
}

// The reply to an answered question, or to a suggestion that was shown.
//
// An answer with rows gets the chart. If the chart fails to render, the reply
// is still sent, with the rows the chart would have drawn as text.
export async function buildAnswerReply(
	input: {
		// The question as asked. Null for a shown suggestion, which is headed by
		// its selection in words.
		question: string | null;
		// The selection in words (describeDraft).
		described: string;
		rows: readonly ChartRow[];
		// The canonical selection, as the Explore URL's query string.
		selection: string;
		// The environment's site (FRONTEND_ORIGIN), where the answer's full
		// table is.
		origin: string;
	},
	render: (svg: string) => Promise<Uint8Array>,
): Promise<AnswerReply> {
	const { rows } = input;
	let chart: Uint8Array | null = null;
	if (rows.length > 0) {
		try {
			chart = await render(buildAskChartSvg(rows));
		} catch (e) {
			logError("discord_ask_chart_failed", e);
		}
	}

	let rowsText: string | null = null;
	if (rows.length === 0) {
		rowsText = NO_ROWS_MESSAGE;
	} else if (!chart) {
		rowsText = rows
			.slice(0, CHART_MAX_ROWS)
			.map((row) => `${escapeMarkdown(rowName(row))}: ${row.value}`)
			.join("\n");
	}

	const url = exploreUrl(input.origin, input.selection);
	const buttonFits = url.length <= BUTTON_URL_MAX;
	const text = fitText({
		heading: `**${escapeMarkdown(input.question ?? input.described)}**`,
		rows: rowsText,
		// A block quote, which is how Discord indents text, in its small size.
		described:
			input.question === null
				? null
				: `> -# *${escapeMarkdown(input.described)}*`,
		link: buttonFits ? null : `[${LINK_LABEL}](${url})`,
	});

	const blocks: ContainerChild[] = [textDisplay(text.heading)];
	if (chart) {
		blocks.push({
			type: MEDIA_GALLERY,
			items: [
				{
					media: { url: `attachment://${CHART_FILENAME}` },
					description: chartAltText(rows),
				},
			],
		});
	}
	if (text.rows) blocks.push(textDisplay(text.rows));
	if (text.described) blocks.push(textDisplay(text.described));
	if (text.link) blocks.push(textDisplay(text.link));
	if (buttonFits) {
		blocks.push({
			type: ACTION_ROW,
			components: [{ type: BUTTON, style: LINK_STYLE, label: LINK_LABEL, url }],
		});
	}
	return {
		message: {
			...containerMessage(blocks),
			...(chart ? { attachments: [{ id: 0, filename: CHART_FILENAME }] } : {}),
		},
		chart,
	};
}
