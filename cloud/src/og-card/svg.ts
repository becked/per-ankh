// SVG primitives for a drawing that carries text and is rasterized by
// renderCardPng (raster.ts), such as a link-preview card (card-svg.ts,
// guide-card-svg.ts), and the palette and date pill the cards share. A change
// here that alters a card needs a new OG_CARD_VERSION (src/lib/og-card.ts).
//
// Text that overflows its box is hard-clipped with a `<clipPath>` rather than
// ellipsised, which is what lets a drawing be built with no font metrics.

import { escapeHtml } from "../../../src/lib/utils/formatting";
import { CARD_FONT_FAMILY } from "../generated/card-fonts";

// The two baked Inter instances (../generated/card-fonts.ts).
export const WEIGHT_NORMAL = 400;
export const WEIGHT_BOLD = 700;

// Line box and baseline, in ems. Inter's ascender is 0.969em and its
// descender 0.241em, so a line is 1.21em tall and its baseline sits 0.8 of the
// way down. Stated here rather than measured per string: nothing built on
// these needs the width of a string it is given, which is what hard-clipping
// buys.
const LINE_HEIGHT = 1.21;
const BASELINE = 0.8;

export function lineBox(fontSize: number): number {
	return Math.round(fontSize * LINE_HEIGHT);
}

export function baselineIn(top: number, fontSize: number): number {
	return top + Math.round(fontSize * LINE_HEIGHT * BASELINE);
}

// ─── Colours ──────────────────────────────────────────────────────────────

// The cards' surfaces and text, mirroring the CSS variables in src/app.css
// (which is the source of truth) and Tailwind's own `gray-400`. Hex rather
// than `rgb(var(--color-…))` for the same reason the chart theme is hex: this
// paints to a raster with no stylesheet to resolve a variable against.
export const SURFACE_RAISED = "#35302b"; // --color-surface-raised, the card itself
export const SURFACE = "#2a2622"; // --color-surface, a stat tile
export const SURFACE_SUNKEN = "#241f1b"; // --color-surface-sunken, the chart box
export const TEXT_BRIGHT = "#dbdee3"; // --color-bright, a tile's value
export const TEXT_LABEL = "#9ca3af"; // text-gray-400, a tile's label
export const TEXT_GRAY_200 = "#eeeeee"; // --color-gray-200, a guide's title
export const TEXT_WHITE = "#ffffff"; // text-white, the uploader
export const TEXT_TAN = "#d2b48c"; // --color-tan, the game title
export const ORANGE = "#ffa500"; // --color-orange, the rule under the wordmark
const PILL_FILL = "#b45309"; // bg-amber-700, at the 40% opacity below
const PILL_FILL_OPACITY = 0.4;
const PILL_TEXT = "#fcd34d"; // text-amber-300

// ─── Primitives ───────────────────────────────────────────────────────────

// Two decimals is finer than a device pixel at these sizes and keeps the
// chart paths from carrying float noise.
export function round(n: number): number {
	return Math.round(n * 100) / 100;
}

export function rect(
	x: number,
	y: number,
	w: number,
	h: number,
	fill: string,
	radius = 0,
	opacity?: number,
): string {
	const r = radius > 0 ? ` rx="${radius}"` : "";
	const o = opacity != null ? ` fill-opacity="${opacity}"` : "";
	return `<rect x="${round(x)}" y="${round(y)}" width="${round(w)}" height="${round(h)}" fill="${fill}"${r}${o}/>`;
}

// The box a `text` is clipped to, for the caller's `<defs>`.
export function clipRect(
	id: string,
	x: number,
	y: number,
	w: number,
	h: number,
): string {
	return `<clipPath id="${id}"><rect x="${round(x)}" y="${round(y)}" width="${round(w)}" height="${round(h)}"/></clipPath>`;
}

// The characters XML 1.0 forbids even when escaped. resvg refuses the whole
// document over one, and a title a user typed or pasted can hold one.
const XML_FORBIDDEN = /[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g;

type Anchor = "start" | "middle" | "end";

export function text(
	x: number,
	baseline: number,
	value: string,
	opts: {
		size: number;
		fill: string;
		weight: number;
		anchor?: Anchor;
		clip?: string;
	},
): string {
	const anchor = opts.anchor ?? "start";
	const clip = opts.clip ? ` clip-path="url(#${opts.clip})"` : "";
	return (
		`<text x="${round(x)}" y="${round(baseline)}" font-family="${CARD_FONT_FAMILY}"` +
		` font-size="${opts.size}" font-weight="${opts.weight}" fill="${opts.fill}"` +
		` text-anchor="${anchor}"${clip}>${escapeHtml(value.replace(XML_FORBIDDEN, ""))}</text>`
	);
}

// ─── Date pill ────────────────────────────────────────────────────────────

// The date chip both components put at the right of their header row:
// `rounded bg-amber-700/40 text-xs text-amber-300`. Its corner radius is a
// third of its type size, as `rounded` (4px) is of `text-xs` (12px).
//
// Fixed width rather than shrink-wrapped: `formatDate` returns `YYYY-MM-DD`
// or "Unknown" and nothing else, so one width holds every card, and sizing it
// to the string is the one thing on either card that would need a text
// measurement. The width is derived from the string instead: in the baked 400
// face, the widest ten characters `formatDate` can return ("4" is the widest
// digit) advance 6.09em, and "Unknown" 4.47em. 6.25em is the next round
// number above the worst case.
const DATE_PILL_WIDTH_EM = 6.25;

export function datePillWidth(fontSize: number): number {
	return DATE_PILL_WIDTH_EM * fontSize;
}

// The pill with its top-left corner at (x, y), one line box tall.
export function datePill(
	x: number,
	y: number,
	fontSize: number,
	label: string,
): string {
	const width = datePillWidth(fontSize);
	return (
		rect(
			x,
			y,
			width,
			lineBox(fontSize),
			PILL_FILL,
			fontSize / 3,
			PILL_FILL_OPACITY,
		) +
		text(x + width / 2, baselineIn(y, fontSize), label, {
			size: fontSize,
			fill: PILL_TEXT,
			weight: WEIGHT_NORMAL,
			anchor: "middle",
		})
	);
}
