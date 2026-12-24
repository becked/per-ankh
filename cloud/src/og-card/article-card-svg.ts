// The article link-preview card, as an SVG string.
//
// It carries what `src/lib/articles/ArticleCard.svelte`, the home panel's article
// card, carries: the title, the author, the first-publish date and the
// excerpt, in the same colours. The layout is its own. The component is a
// small card in a list, and this one fills a 1200×630 canvas that a chat shows
// at about a third of that size. So the title and excerpt take the top, and
// the author, date and wordmark share a row under a rule at the bottom.
//
// There is no avatar. It is a remote cdn.discordapp.com URL, and resvg makes no
// network requests.

import { formatDate } from "../../../src/lib/utils/formatting";
import { CARD_HEIGHT, CARD_WIDTH } from "../../../src/lib/og-card";
import { CARD_WORDMARK } from "../generated/card-fonts";
import type { PublicArticleCard } from "../articles/handlers";
import {
	baselineIn,
	datePill,
	datePillWidth,
	lineBox,
	ORANGE,
	rect,
	round,
	SURFACE_RAISED,
	text,
	TEXT_GRAY_200,
	TEXT_LABEL,
	TEXT_TAN,
	WEIGHT_BOLD,
	WEIGHT_NORMAL,
} from "./svg";
import { textWidth, wrapText, type TextStyle } from "./wrap";

const PAD = 56;
const CONTENT_WIDTH = CARD_WIDTH - 2 * PAD;

const TITLE: TextStyle = { size: 54, weight: WEIGHT_BOLD };
const TITLE_LINE = 62;
const TITLE_MAX_LINES = 2;

const EXCERPT: TextStyle = { size: 38, weight: WEIGHT_NORMAL };
const EXCERPT_LINE = 53;
const EXCERPT_GAP = 22;

// The bottom row: the author, the date pill and the wordmark.
const META: TextStyle = { size: 36, weight: WEIGHT_NORMAL };
const META_GAP = 24;
const META_TOP = CARD_HEIGHT - PAD + 8 - lineBox(META.size);

const RULE_HEIGHT = 2;
const RULE_TOP = META_TOP - 24;

// The least space between the excerpt's last line and the rule.
const RULE_GAP = 24;

// Added around the wordmark's hieroglyph, in its font's units. Its face has one
// weight, which is much thinner than the 700 of the name beside it.
const GLYPH_STROKE = 22;

const WORDMARK_GLYPH_SCALE = META.size / CARD_WORDMARK.glyphUnitsPerEm;
const WORDMARK_TEXT_OFFSET =
	CARD_WORDMARK.glyphAdvance * WORDMARK_GLYPH_SCALE +
	CARD_WORDMARK.spaceEm * META.size;
const WORDMARK_WIDTH = WORDMARK_TEXT_OFFSET + CARD_WORDMARK.textEm * META.size;

// The header's "𓉑 Per Ankh" (Wordmark.svelte). The hieroglyph is a baked
// outline (CARD_WORDMARK, from bake-card-fonts.ts), placed on the line's
// baseline and flipped from the font's y-up units.
function wordmark(x: number, top: number): string {
	const baseline = baselineIn(top, META.size);
	return (
		`<path d="${CARD_WORDMARK.glyphPath}" fill="${TEXT_GRAY_200}"` +
		` stroke="${TEXT_GRAY_200}" stroke-width="${GLYPH_STROKE}"` +
		` transform="translate(${round(x)} ${round(baseline)}) scale(${WORDMARK_GLYPH_SCALE} ${-WORDMARK_GLYPH_SCALE})"/>` +
		text(x + WORDMARK_TEXT_OFFSET, baseline, CARD_WORDMARK.text, {
			size: META.size,
			fill: TEXT_GRAY_200,
			weight: WEIGHT_BOLD,
		})
	);
}

// Lines of one style, the first line's box starting at `top`.
function textLines(
	lines: string[],
	top: number,
	lineHeight: number,
	style: TextStyle,
	fill: string,
): string {
	return lines
		.map((line, i) =>
			text(PAD, baselineIn(top + i * lineHeight, style.size), line, {
				...style,
				fill,
			}),
		)
		.join("");
}

/**
 * The card for one published article, as an SVG document string.
 *
 * Pure: no fetches, no fonts, no wasm. `renderCardPng` (raster.ts) is what
 * turns it into the bytes the route serves.
 */
export function buildArticleCardSvg(article: PublicArticleCard): string {
	const title = wrapText(article.title, TITLE, CONTENT_WIDTH, TITLE_MAX_LINES);
	const titleTop = PAD - 8;

	// The excerpt takes the lines the title leaves above the rule.
	const excerptTop = titleTop + title.length * TITLE_LINE + EXCERPT_GAP;
	const excerpt = wrapText(
		article.excerpt,
		EXCERPT,
		CONTENT_WIDTH,
		Math.floor((RULE_TOP - RULE_GAP - excerptTop) / EXCERPT_LINE),
	);

	const wordmarkX = CARD_WIDTH - PAD - WORDMARK_WIDTH;
	const pillWidth = datePillWidth(META.size);
	const [author = ""] = wrapText(
		article.author_name,
		META,
		wordmarkX - PAD - pillWidth - 2 * META_GAP,
		1,
	);
	const pillX = PAD + textWidth(author, META) + META_GAP;

	const body = [
		rect(0, 0, CARD_WIDTH, CARD_HEIGHT, SURFACE_RAISED),
		textLines(title, titleTop, TITLE_LINE, TITLE, TEXT_GRAY_200),
		textLines(excerpt, excerptTop, EXCERPT_LINE, EXCERPT, TEXT_LABEL),
		rect(PAD, RULE_TOP, CONTENT_WIDTH, RULE_HEIGHT, ORANGE),
		text(PAD, baselineIn(META_TOP, META.size), author, {
			...META,
			fill: TEXT_TAN,
		}),
		datePill(
			pillX,
			META_TOP,
			META.size,
			formatDate(article.first_published_at),
		),
		wordmark(wordmarkX, META_TOP),
	];

	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}">` +
		body.join("") +
		`</svg>`
	);
}
