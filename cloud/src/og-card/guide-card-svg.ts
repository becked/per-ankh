// The guide link-preview card, as an SVG string.
//
// A second rendering of `src/lib/guides/GuideCard.svelte`, the home panel's
// guide card, the way card-svg.ts is of RecentSaveCard: the same raised card,
// the same title, the same author and date row, in the same colours. Three
// things differ from the component:
//
//   - No excerpt. The component clamps it to three lines, and breaking a line
//     needs the width of the text, which neither card measures (svg.ts). The
//     page's og:description carries the excerpt under the image.
//   - No avatar. It is a remote cdn.discordapp.com URL, and resvg makes no
//     network requests.
//   - The header's wordmark (CloudHeader.svelte) sits above the title.
//     Nothing else on a guide card says which site it is from.
//
// The title is one line, clipped at the card's right padding. A title too long
// for it loses its tail mid-glyph, with no ellipsis: an ellipsis needs to know
// where the line ends.
//
// Everything below is `<value in GuideCard.svelte> × 3`, where card-svg.ts
// doubles its component. The game card fills the canvas with ten tiles and a
// chart, and this one has two lines of text, so its type can be larger. At × 3
// the title line is 23.5em wide, which holds about 48 characters of English:
// the baked 700 face averages 0.49em a character over a sentence of it.

import { formatDate } from "../../../src/lib/utils/formatting";
import { CARD_HEIGHT, CARD_WIDTH } from "../../../src/lib/og-card";
import { CARD_WORDMARK } from "../generated/card-fonts";
import type { PublicGuideCard } from "../guides/handlers";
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
	TEXT_TAN,
	WEIGHT_BOLD,
	WEIGHT_NORMAL,
} from "./svg";

const SCALE = 3;
const CARD_PAD = 12 * SCALE; // p-3
const CARD_RADIUS = 8 * SCALE; // rounded-lg
const TITLE_SIZE = 16 * SCALE; // the title's text-base
const META_SIZE = 12 * SCALE; // the author row's text-xs
const META_GAP = 4 * SCALE; // mt-1 above the author row
const AUTHOR_GAP = 8 * SCALE; // gap-2 between the author and the date

// The wordmark is the header's, set at the author row's size: it says where
// the card is from, and the title is what the card is about. The header sets
// it `text-3xl` (30px) with `pb-1` and a `border-b-2` rule, so those two scale
// by the same factor as the type.
const WORDMARK_SIZE = META_SIZE;
const WORDMARK_SCALE = WORDMARK_SIZE / 30;
const WORDMARK_RULE_GAP = 4 * WORDMARK_SCALE; // pb-1
const WORDMARK_RULE = 2 * WORDMARK_SCALE; // border-b-2

// The header's "𓉑 Per Ankh", top-left. The hieroglyph is a baked outline
// (CARD_WORDMARK, from bake-card-fonts.ts), placed on the line's baseline and
// flipped from the font's y-up units. The orange rule spans the wordmark's
// width, which the baker measures: like the date pill's (svg.ts), it is the
// width of a fixed string, so the card measures nothing.
function wordmark(x: number, top: number): string {
	const baseline = baselineIn(top, WORDMARK_SIZE);
	const glyphScale = WORDMARK_SIZE / CARD_WORDMARK.glyphUnitsPerEm;
	const textX =
		x +
		CARD_WORDMARK.glyphAdvance * glyphScale +
		CARD_WORDMARK.spaceEm * WORDMARK_SIZE;
	const width = textX + CARD_WORDMARK.textEm * WORDMARK_SIZE - x;
	return (
		`<path d="${CARD_WORDMARK.glyphPath}" fill="${TEXT_GRAY_200}"` +
		` transform="translate(${round(x)} ${round(baseline)}) scale(${glyphScale} ${-glyphScale})"/>` +
		text(textX, baseline, CARD_WORDMARK.text, {
			size: WORDMARK_SIZE,
			fill: TEXT_GRAY_200,
			weight: WEIGHT_BOLD,
		}) +
		rect(
			x,
			top + lineBox(WORDMARK_SIZE) + WORDMARK_RULE_GAP,
			width,
			WORDMARK_RULE,
			ORANGE,
		)
	);
}

/**
 * The card for one published guide, as an SVG document string.
 *
 * Pure: no fetches, no fonts, no wasm. `renderCardPng` (raster.ts) is what
 * turns it into the bytes the route serves.
 */
export function buildGuideCardSvg(guide: PublicGuideCard): string {
	const contentWidth = CARD_WIDTH - 2 * CARD_PAD;
	const titleLine = lineBox(TITLE_SIZE);
	const metaLine = lineBox(META_SIZE);

	// The title and the author row, centred on the canvas, as card-svg.ts
	// centres its rows when it has no chart below them.
	const top = Math.round((CARD_HEIGHT - (titleLine + META_GAP + metaLine)) / 2);
	const metaTop = top + titleLine + META_GAP;

	// The date at the right of the author row, as the component's `ml-auto`
	// pill is. The author takes the rest of the row, and clips short of it.
	const pillX = CARD_WIDTH - CARD_PAD - datePillWidth(META_SIZE);
	const authorWidth = pillX - AUTHOR_GAP - CARD_PAD;

	const defs =
		`<clipPath id="title"><rect x="${CARD_PAD}" y="${top}" width="${contentWidth}" height="${titleLine}"/></clipPath>` +
		`<clipPath id="author"><rect x="${CARD_PAD}" y="${metaTop}" width="${round(authorWidth)}" height="${metaLine}"/></clipPath>`;

	const body = [
		rect(0, 0, CARD_WIDTH, CARD_HEIGHT, SURFACE_RAISED, CARD_RADIUS),
		wordmark(CARD_PAD, CARD_PAD),
		text(CARD_PAD, baselineIn(top, TITLE_SIZE), guide.title, {
			size: TITLE_SIZE,
			fill: TEXT_GRAY_200,
			weight: WEIGHT_BOLD,
			clip: "title",
		}),
		text(CARD_PAD, baselineIn(metaTop, META_SIZE), guide.author_name, {
			size: META_SIZE,
			fill: TEXT_TAN,
			weight: WEIGHT_NORMAL,
			clip: "author",
		}),
		datePill(pillX, metaTop, META_SIZE, formatDate(guide.first_published_at)),
	];

	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}">` +
		`<defs>${defs}</defs>` +
		body.join("") +
		`</svg>`
	);
}
