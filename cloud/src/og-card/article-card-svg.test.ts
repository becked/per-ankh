// The article card's SVG builder. Pure, like card-svg.ts, so what is pinned here
// is what an SVG string can get wrong that a PNG would hide: unescaped text,
// a line that runs past its box, and a component field that went missing. The
// rasterizer runs in cloud/test/integration/articles/og-card.test.ts.

import { describe, expect, it } from "vitest";
import { buildArticleCardSvg } from "./article-card-svg";
import { CARD_HEIGHT, CARD_WIDTH } from "../../../src/lib/og-card";
import { CARD_WORDMARK } from "../generated/card-fonts";
import type { PublicArticleCard } from "../articles/handlers";

function article(over: Partial<PublicArticleCard> = {}): PublicArticleCard {
	return {
		title: "Turn Timer Reference",
		author_name: "becked",
		first_published_at: "2026-12-12T19:48:00.000Z",
		excerpt: "Settle on the river.",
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

describe("buildArticleCardSvg", () => {
	it("declares the canvas the meta tags promise", () => {
		const svg = buildArticleCardSvg(article());
		expect(svg.startsWith("<svg ")).toBe(true);
		expect(svg).toContain(`width="${CARD_WIDTH}" height="${CARD_HEIGHT}"`);
		expect(svg).toContain(`viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}"`);
	});

	it("draws the component's title, author, first-publish date and excerpt", () => {
		const svg = buildArticleCardSvg(article());
		textElement(svg, "Turn Timer Reference");
		textElement(svg, "becked");
		textElement(svg, "2026-12-12");
		textElement(svg, "Settle on the river.");
	});

	it("draws the header's wordmark", () => {
		const svg = buildArticleCardSvg(article());
		expect(svg).toContain(`d="${CARD_WORDMARK.glyphPath}"`);
		textElement(svg, CARD_WORDMARK.text);
	});

	it("ends a title, an excerpt and an author that are too long with an ellipsis", () => {
		const words = (word: string) => Array(100).fill(word).join(" ");
		const svg = buildArticleCardSvg(
			article({
				title: words("title"),
				excerpt: words("excerpt"),
				author_name: words("author"),
			}),
		);
		const lines = (word: string) =>
			svg.match(new RegExp(`>${word}[^<]*</text>`, "g")) ?? [];
		expect(lines("title")).toHaveLength(2);
		// Two title lines leave room for five of the excerpt.
		expect(lines("excerpt")).toHaveLength(5);
		expect(lines("author")).toHaveLength(1);
		for (const word of ["title", "excerpt", "author"]) {
			expect(lines(word).at(-1)).toMatch(/…<\/text>$/);
		}
	});

	it("gives the excerpt the line a short title leaves", () => {
		const svg = buildArticleCardSvg(
			article({ excerpt: Array(100).fill("excerpt").join(" ") }),
		);
		expect(svg.match(/>excerpt[^<]*<\/text>/g)).toHaveLength(6);
	});

	it("escapes the author's text", () => {
		const svg = buildArticleCardSvg(
			article({ title: "Rome <script> & you", author_name: '"quoted"' }),
		);
		expect(svg).not.toContain("<script>");
		expect(svg).toContain("Rome &lt;script&gt; &amp; you");
	});

	it("drops the characters XML forbids, which would fail the render", () => {
		const svg = buildArticleCardSvg(
			article({
				title: "Turn\u0001 Timers\uffff",
				author_name: "bec\u001fked",
			}),
		);
		textElement(svg, "Turn Timers");
		textElement(svg, "becked");
	});
});
