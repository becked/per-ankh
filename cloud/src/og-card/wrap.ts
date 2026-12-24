// Breaking text into lines for a card, from the advances baked beside the
// faces it is drawn in (../generated/card-fonts.ts). resvg ignores SVG text
// wrapping, so a card places each line itself.
//
// A width is the sum of the codepoints' advances. That leaves out kerning, so
// it differs from the drawn width by a little. A codepoint outside the baked
// set draws nothing, but resvg still moves on by the face's `.notdef` advance.

import { CARD_FONT_ADVANCES } from "../generated/card-fonts";

type Weight = 400 | 700;

function advances(weight: Weight): Map<number, number> {
	return new Map(
		CARD_FONT_ADVANCES.codepoints.map((cp, i) => [
			cp,
			CARD_FONT_ADVANCES[weight].advances[i],
		]),
	);
}

const ADVANCES: Record<Weight, Map<number, number>> = {
	400: advances(400),
	700: advances(700),
};

export interface TextStyle {
	size: number;
	weight: Weight;
}

export function textWidth(value: string, { size, weight }: TextStyle): number {
	let units = 0;
	for (const char of value) {
		units +=
			ADVANCES[weight].get(char.codePointAt(0)!) ??
			CARD_FONT_ADVANCES[weight].notdef;
	}
	return (units / CARD_FONT_ADVANCES.unitsPerEm) * size;
}

// The longest start of `value` that fits, at least one character so that a
// caller splitting a word always advances.
function fittingPrefix(value: string, style: TextStyle, width: number): string {
	let prefix = "";
	for (const char of value) {
		if (prefix !== "" && textWidth(prefix + char, style) > width) break;
		prefix += char;
	}
	return prefix;
}

// `line` cut back until it fits with an ellipsis, at a space when it has one.
// Punctuation left at the cut goes too.
function ellipsize(line: string, style: TextStyle, width: number): string {
	let cut = line;
	while (textWidth(`${cut}…`, style) > width) {
		const space = cut.lastIndexOf(" ");
		if (space === -1) {
			cut = fittingPrefix(cut, style, width - textWidth("…", style));
			break;
		}
		cut = cut.slice(0, space);
	}
	return `${cut.replace(/[\s.,:;…]+$/, "")}…`;
}

/**
 * `value` in at most `maxLines` lines of `width`, broken at spaces, with an
 * ellipsis on the last line when there is more. A word wider than a line is
 * split.
 */
export function wrapText(
	value: string,
	style: TextStyle,
	width: number,
	maxLines: number,
): string[] {
	const lines: string[] = [];
	let line = "";
	for (const word of value.split(/\s+/).filter((w) => w !== "")) {
		const joined = line === "" ? word : `${line} ${word}`;
		if (textWidth(joined, style) <= width) {
			line = joined;
			continue;
		}
		if (line !== "") lines.push(line);
		line = word;
		while (textWidth(line, style) > width) {
			const prefix = fittingPrefix(line, style, width);
			lines.push(prefix);
			line = line.slice(prefix.length);
		}
	}
	if (line !== "") lines.push(line);
	if (lines.length <= maxLines) return lines;
	return [
		...lines.slice(0, maxLines - 1),
		ellipsize(lines[maxLines - 1], style, width),
	];
}
