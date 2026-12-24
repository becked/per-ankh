// SVG primitives for a drawing that carries text and is rasterized by
// renderCardPng (raster.ts), such as the link-preview card (card-svg.ts). A
// change here that alters the card needs a new OG_CARD_VERSION
// (src/lib/og-card.ts).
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
// these needs a text *width*, which is what hard-clipping buys.
const LINE_HEIGHT = 1.21;
const BASELINE = 0.8;

export function lineBox(fontSize: number): number {
	return Math.round(fontSize * LINE_HEIGHT);
}

export function baselineIn(top: number, fontSize: number): number {
	return top + Math.round(fontSize * LINE_HEIGHT * BASELINE);
}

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
		` text-anchor="${anchor}"${clip}>${escapeHtml(value)}</text>`
	);
}
