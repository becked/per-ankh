// The guide card's SVG builder. Pure, like card-svg.ts, so what is pinned here
// is what an SVG string can get wrong that a PNG would hide: unescaped text,
// a string that is not clipped to its box, and a component field that went
// missing. The rasterizer runs in cloud/test/integration/guides/og-card.test.ts.

import { describe, expect, it } from "vitest";
import { buildGuideCardSvg } from "./guide-card-svg";
import { CARD_HEIGHT, CARD_WIDTH } from "../../../src/lib/og-card";
import { CARD_WORDMARK } from "../generated/card-fonts";
import type { PublicGuideCard } from "../guides/handlers";

function guide(over: Partial<PublicGuideCard> = {}): PublicGuideCard {
	return {
		title: "Turn Timer Reference",
		author_name: "becked",
		first_published_at: "2026-12-12T19:48:00.000Z",
		...over,
	};
}

// The `<text>` element whose content is `value`, so a case can read its
// attributes.
function textElement(svg: string, value: string): string {
	const match = svg.match(new RegExp(`<text [^>]*>${value}</text>`));
	expect(match, `no <text> for ${value}`).not.toBeNull();
	return match![0];
}

describe("buildGuideCardSvg", () => {
	it("declares the canvas the meta tags promise", () => {
		const svg = buildGuideCardSvg(guide());
		expect(svg.startsWith("<svg ")).toBe(true);
		expect(svg).toContain(`width="${CARD_WIDTH}" height="${CARD_HEIGHT}"`);
		expect(svg).toContain(`viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}"`);
	});

	it("draws the component's title, author and first-publish date", () => {
		const svg = buildGuideCardSvg(guide());
		textElement(svg, "Turn Timer Reference");
		textElement(svg, "becked");
		textElement(svg, "2026-12-12");
	});

	it("draws the header's wordmark", () => {
		const svg = buildGuideCardSvg(guide());
		expect(svg).toContain(`d="${CARD_WORDMARK.glyphPath}"`);
		textElement(svg, CARD_WORDMARK.text);
	});

	it("clips the title and the author to their boxes", () => {
		// The one-line title is the design: a title too long for the line is
		// cut at the card's padding rather than running off the canvas.
		const svg = buildGuideCardSvg(
			guide({ title: "A".repeat(100), author_name: "B".repeat(64) }),
		);
		expect(textElement(svg, "A{100}")).toContain('clip-path="url(#title)"');
		expect(textElement(svg, "B{64}")).toContain('clip-path="url(#author)"');
		expect(svg).toContain('<clipPath id="title">');
		expect(svg).toContain('<clipPath id="author">');
	});

	it("escapes the author's text", () => {
		const svg = buildGuideCardSvg(
			guide({ title: "Rome <script> & you", author_name: '"quoted"' }),
		);
		expect(svg).not.toContain("<script>");
		expect(svg).toContain("Rome &lt;script&gt; &amp; you");
	});

	it("drops the characters XML forbids, which would fail the render", () => {
		const svg = buildGuideCardSvg(
			guide({ title: "Turn\u0001 Timers\uffff", author_name: "bec\u001fked" }),
		);
		textElement(svg, "Turn Timers");
		textElement(svg, "becked");
	});
});
