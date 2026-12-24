// What the Discord bot's /per-ankh ask command sends (issue #520): the messages
// for an answer and for a refusal. Pure apart from the chart render, which the
// caller passes in.
//
// An answer is one embed: the question as asked, the question as the model
// read it (describeDraft, the sentence the Explore input shows), a chart of
// the top rows, and a link to the full table on Explore. Labels and number
// formats are the Explore table's own (src/lib/query/value-labels.ts).

import {
	escapeLineStart,
	INLINE_SPECIAL,
} from "../../../src/lib/guides/markdown";
import {
	NO_ROWS_MESSAGE,
	NOT_RECORDED_LABEL,
} from "../../../src/lib/query/copy";
import {
	formatMeasure,
	rosterFor,
	valueLabel,
} from "../../../src/lib/query/value-labels";
import { logError } from "../log";
import type { QuerySource } from "../query/catalog";
import type { QueryAnswer } from "../query/handlers";
import { buildAskChartSvg, CHART_MAX_ROWS, type ChartRow } from "./ask-chart";

// Discord's message flag for a reply only the invoking user sees.
const EPHEMERAL = 64;

// Discord's ceiling on a message's plain text.
const CONTENT_MAX = 2000;

// Discord's ceiling on an embed's description.
const DESCRIPTION_MAX = 4096;

// The room for the footer. Discord caps an embed's text at 6000 characters in
// total, which is under the description's and the footer's own ceilings (2048)
// together.
const FOOTER_MAX = 6000 - DESCRIPTION_MAX;

export const CHART_FILENAME = "chart.png";

// The body of a message create or edit. `allowed_mentions` is always the
// empty parse list, so no text the bot sends can ping a user or a role.
export interface DiscordMessage {
	content?: string;
	embeds?: Record<string, unknown>[];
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
// The inline set and the line-start markers are the ones the guide export
// escapes for CommonMark (src/lib/guides/markdown.ts). A bare URL still
// becomes a link, and `@everyone` is stopped by allowed_mentions, not here.
// The model's text can span lines, so each line's start is escaped.
export function escapeMarkdown(value: string): string {
	return value
		.replace(INLINE_SPECIAL, "\\$&")
		.split("\n")
		.map(escapeLineStart)
		.join("\n");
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
								valueLabel(
									row[column.key],
									column.type,
									vocab,
									NOT_RECORDED_LABEL,
								),
							)
							.join(" · "),
			value: formatMeasure(raw),
			amount: amount !== null && Number.isFinite(amount) ? amount : null,
			...(nationKey === null
				? {}
				: { nation: row[nationKey] as string | null }),
		};
	});
}

// The embed's description: the question, then the rows and the link where
// they fit under Discord's ceiling. The link is kept ahead of the rows.
function fitDescription(parts: {
	question: string;
	rows: string | null;
	link: string;
}): string {
	let room = DESCRIPTION_MAX - parts.question.length;
	const fits = (part: string | null): part is string => {
		if (part === null || part.length + 2 > room) return false;
		room -= part.length + 2;
		return true;
	};
	const link = fits(parts.link) ? [parts.link] : [];
	const rows = fits(parts.rows) ? [parts.rows] : [];
	return [parts.question, ...rows, ...link].join("\n\n");
}

// The embed's footer: the selection in words, then the row count on its own
// line when the answer has more rows than the reply shows. Discord prints a
// footer as plain text, so nothing in it is escaped. A selection too long for
// the footer is left out.
function footerText(described: string, rowsNote: string | null): string | null {
	const full = rowsNote ? `${described}\n${rowsNote}` : described;
	return full.length <= FOOTER_MAX ? full : rowsNote;
}

export interface AnswerReply {
	message: DiscordMessage;
	// The chart's PNG, attached as CHART_FILENAME. Null when the answer is sent
	// as text.
	chart: Uint8Array | null;
}

// The reply to an answered question.
//
// An answer of two or more rows gets the chart. One row has nothing to
// compare, so it is sent as text. If the chart fails to render, the reply is
// still sent, with the rows the chart would have drawn as text.
export async function buildAnswerReply(
	input: {
		question: string;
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
	if (rows.length > 1) {
		try {
			chart = await render(buildAskChartSvg(rows));
		} catch (e) {
			logError("discord_ask_chart_failed", e);
		}
	}

	const shown = rows.slice(0, CHART_MAX_ROWS);
	let rowsText: string | null = null;
	if (rows.length === 0) {
		rowsText = NO_ROWS_MESSAGE;
	} else if (!chart) {
		rowsText = shown
			.map((row) => `${escapeMarkdown(row.label)}: **${row.value}**`)
			.join("\n");
	}

	const embed: Record<string, unknown> = {
		description: fitDescription({
			question: `**${escapeMarkdown(input.question)}**`,
			rows: rowsText,
			link: `[Open in Explore](${input.origin}/stats/explore?${input.selection})`,
		}),
	};
	if (chart) embed.image = { url: `attachment://${CHART_FILENAME}` };
	const footer = footerText(
		input.described,
		rows.length > shown.length
			? `Showing ${shown.length} of ${rows.length} rows`
			: null,
	);
	if (footer) embed.footer = { text: footer };
	return {
		message: {
			embeds: [embed],
			...(chart ? { attachments: [{ id: 0, filename: CHART_FILENAME }] } : {}),
			allowed_mentions: { parse: [] },
		},
		chart,
	};
}
