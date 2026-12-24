import { describe, expect, it } from "vitest";
import {
	ARTICLE_MARK_TYPES,
	ARTICLE_NODE_TYPES,
	type ArticleBlockNode,
	type ArticleDoc,
	type ArticleInlineNode,
	type ArticleMark,
	type ArticleParagraphNode,
	type ArticleTableCellNode,
	type ArticleTableRowNode,
	type ArticleTextNode,
} from "../../../src/lib/articles/content";
import { articleMarkdown } from "../../../src/lib/articles/markdown";

// The export's Markdown (issue #447). Each expected string should render as
// the article page renders the same document, except where the header of
// markdown.ts says what is written instead.

const SRC = (id: string): string => `https://img.example/articles/g/${id}.webp`;

function imagePath(src: string): string {
	const id = /\/([^/]+)\.webp$/.exec(src)?.[1];
	return id == null ? src : `images/${id}.webp`;
}

const BOLD: ArticleMark = { type: "bold" };
const ITALIC: ArticleMark = { type: "italic" };
const link = (href: string): ArticleMark => ({ type: "link", attrs: { href } });
const BREAK: ArticleInlineNode = { type: "hardBreak" };

function text(value: string, ...marks: ArticleMark[]): ArticleTextNode {
	return marks.length > 0
		? { type: "text", text: value, marks }
		: { type: "text", text: value };
}

function p(...content: ArticleInlineNode[]): ArticleParagraphNode {
	return content.length > 0
		? { type: "paragraph", content }
		: { type: "paragraph" };
}

function cell(...content: ArticleParagraphNode[]): ArticleTableCellNode {
	return { type: "tableCell", content };
}

function row(...content: ArticleTableCellNode[]): ArticleTableRowNode {
	return { type: "tableRow", content };
}

function markdown(content: ArticleBlockNode[], title = ""): string {
	return articleMarkdown(title, { type: "doc", content }, imagePath);
}

// Every node and mark type an article may hold, once each at least.
const EVERYTHING: ArticleDoc = {
	type: "doc",
	content: [
		{
			type: "heading",
			attrs: { level: 2 },
			content: [text("The first ten turns")],
		},
		p(
			text("Settle "),
			text("on the river", BOLD),
			text(", then "),
			text("scout", ITALIC),
			text(". Read "),
			text("the wiki", link("https://example.org/wiki")),
			text("."),
			BREAK,
			text("Then build."),
		),
		{
			type: "bulletList",
			content: [
				{ type: "listItem", content: [p(text("Warrior"))] },
				{
					type: "listItem",
					content: [
						p(text("Settler")),
						{
							type: "orderedList",
							attrs: { start: 1, type: null },
							content: [
								{ type: "listItem", content: [p(text("Found a city"))] },
							],
						},
					],
				},
			],
		},
		{ type: "heading", attrs: { level: 3 }, content: [text("Order")] },
		{
			type: "orderedList",
			attrs: { start: 3, type: "i" },
			content: [
				{ type: "listItem", content: [p(text("Third"))] },
				{ type: "listItem", content: [p(text("Fourth"))] },
			],
		},
		{ type: "blockquote", content: [p(text("A quote."))] },
		{ type: "horizontalRule" },
		{ type: "image", attrs: { src: SRC("a"), width: null, height: null } },
		{ type: "image", attrs: { src: SRC("b"), width: 320, height: 180 } },
		{
			type: "table",
			content: [
				row(cell(p(text("Unit"))), cell(p(text("Cost")))),
				row(cell(p(text("Warrior"))), cell(p(text("30")))),
			],
		},
	],
};

function typesIn(doc: ArticleDoc): { nodes: Set<string>; marks: Set<string> } {
	const nodes = new Set<string>();
	const marks = new Set<string>();
	const walk = (node: { type: string; content?: unknown; marks?: unknown }) => {
		nodes.add(node.type);
		for (const mark of (node.marks as { type: string }[] | undefined) ?? []) {
			marks.add(mark.type);
		}
		for (const child of (node.content as (typeof node)[] | undefined) ?? []) {
			walk(child);
		}
	};
	walk(doc);
	return { nodes, marks };
}

describe("articleMarkdown", () => {
	it("covers every node and mark an article may hold", () => {
		// A type added to content.ts fails here until the fixture, and so the
		// assertion below, shows how it is written.
		const { nodes, marks } = typesIn(EVERYTHING);
		expect([...nodes].sort()).toEqual([...ARTICLE_NODE_TYPES].sort());
		expect([...marks].sort()).toEqual([...ARTICLE_MARK_TYPES].sort());
	});

	it("writes the title as the h1, then every node and mark", () => {
		expect(articleMarkdown("Opening with Rome", EVERYTHING, imagePath)).toBe(
			[
				"# Opening with Rome",
				"",
				"## The first ten turns",
				"",
				"Settle **on the river**, then *scout*. Read [the wiki](https://example.org/wiki).\\",
				"Then build.",
				"",
				"- Warrior",
				"- Settler",
				"  1. Found a city",
				"",
				"### Order",
				"",
				// The start number survives. The roman marker does not.
				"3. Third",
				"4. Fourth",
				"",
				"> A quote.",
				"",
				"***",
				"",
				"![](images/a.webp)",
				"",
				'<img src="images/b.webp" alt="" width="320" height="180">',
				"",
				"| Unit | Cost |",
				"| --- | --- |",
				"| Warrior | 30 |",
				"",
			].join("\n"),
		);
	});

	it("leaves out the h1 of an untitled draft, and escapes a title", () => {
		expect(markdown([p(text("x"))])).toBe("x\n");
		expect(markdown([p(text("x"))], "Rome #1: *the* article")).toBe(
			"# Rome \\#1: \\*the\\* article\n\nx\n",
		);
	});

	it("escapes text that would read as structure", () => {
		expect(
			markdown([
				p(text("# not a heading")),
				p(text("1. not a list")),
				p(text("- not a bullet")),
				p(text("*stars* and _underscores_")),
				p(text("> not a quote")),
				p(text("`code` [brackets] <tag> a|b ~x~ &amp; \\")),
			]),
		).toBe(
			[
				"\\# not a heading",
				"",
				"1\\. not a list",
				"",
				"\\- not a bullet",
				"",
				"\\*stars\\* and \\_underscores\\_",
				"",
				"\\> not a quote",
				"",
				"\\`code\\` \\[brackets\\] \\<tag> a\\|b \\~x\\~ \\&amp; \\\\",
				"",
			].join("\n"),
		);
	});

	it("escapes a block marker after a hard break, and drops indentation", () => {
		expect(
			markdown([
				p(text("first"), BREAK, text("2) not a list"), BREAK, text("---")),
				p(text("     four spaces")),
			]),
		).toBe("first\\\n2\\) not a list\\\n\\---\n\nfour spaces\n");
	});

	it("writes emphasis with whitespace outside the delimiters", () => {
		expect(
			markdown([
				p(text("bold ", BOLD), text("text")),
				p(
					text("all bold ", BOLD),
					text("and italic", BOLD, ITALIC),
					text(" inside", BOLD),
				),
				p(
					text("over ", BOLD),
					text("lap", BOLD, ITALIC),
					text(" ping", ITALIC),
				),
				p(text("un"), text("believ", BOLD), text("able")),
				p(text('"quoted"', ITALIC), text(", then")),
			]),
		).toBe(
			[
				"**bold** text",
				"",
				"**all bold *and italic* inside**",
				"",
				"**over *lap*** *ping*",
				"",
				"un**believ**able",
				"",
				'*"quoted"*, then',
				"",
			].join("\n"),
		);
	});

	it("writes <strong> and <em> where * delimiters would pair differently", () => {
		// `**over*lap***` then `*ping*` would run the closers into the opener.
		expect(
			markdown([
				p(text("over", BOLD), text("lap", BOLD, ITALIC), text("ping", ITALIC)),
			]),
		).toBe("<strong>over<em>lap</em></strong><em>ping</em>\n");
		// © is punctuation to some renderers and not to others.
		expect(markdown([p(text("a"), text("©", BOLD), text("b"))])).toBe(
			"a<strong>©</strong>b\n",
		);
	});

	it("writes links with the destination escaped, and keeps them from reading as images", () => {
		expect(
			markdown([
				p(text("Wow!"), text("a link", link("https://example.org/a_(b) c"))),
				p(
					text("see "),
					text("the ", link("https://a.org")),
					text("wiki", BOLD, link("https://a.org")),
					text(" now"),
				),
			]),
		).toBe(
			[
				"Wow\\![a link](https://example.org/a_\\(b\\)%20c)",
				"",
				"see [the **wiki**](https://a.org) now",
				"",
			].join("\n"),
		);
	});

	it("writes a table cell on one line, with its pipes escaped", () => {
		expect(
			markdown([
				{
					type: "table",
					content: [
						row(cell(p()), cell(p(text("a|b")))),
						row(
							cell(
								p(text("one")),
								p(),
								p(text("two"), BREAK, text("three", ITALIC)),
							),
							cell(p(text("x", link("https://example.org/a|b")))),
						),
					],
				},
			]),
		).toBe(
			[
				"|  | a\\|b |",
				"| --- | --- |",
				"| one<br><br>two<br>*three* | [x](https://example.org/a\\|b) |",
				"",
			].join("\n"),
		);
	});

	it("indents nested blocks in list items and blockquotes", () => {
		expect(
			markdown([
				{
					type: "orderedList",
					attrs: { start: 1, type: null },
					content: [
						{ type: "listItem", content: [p(text("a")), p(text("more"))] },
						{
							type: "listItem",
							content: [
								p(text("b")),
								{
									type: "image",
									attrs: { src: SRC("c"), width: 64, height: 64 },
								},
							],
						},
					],
				},
				{
					type: "bulletList",
					content: [
						{
							type: "listItem",
							content: [
								p(),
								{
									type: "blockquote",
									content: [p(text("quoted"), BREAK, text("- still quoted"))],
								},
							],
						},
					],
				},
			]),
		).toBe(
			[
				"1. a",
				"",
				"   more",
				"",
				"2. b",
				"",
				'   <img src="images/c.webp" alt="" width="64" height="64">',
				"",
				"- > quoted\\",
				"  > \\- still quoted",
				"",
			].join("\n"),
		);
	});

	it("puts a blank line before a nested list whose first line can't interrupt the paragraph", () => {
		const ul = (...items: ArticleBlockNode[][]): ArticleBlockNode => ({
			type: "bulletList",
			content: items.map((content) => ({ type: "listItem", content })),
		});
		const ol = (
			start: number,
			...items: ArticleBlockNode[][]
		): ArticleBlockNode => ({
			type: "orderedList",
			attrs: { start, type: null },
			content: items.map((content) => ({ type: "listItem", content })),
		});
		const under = (list: ArticleBlockNode): string =>
			markdown([ul([p(text("foo")), list])]);
		// An empty item is its marker alone. Straight under the paragraph, `-`
		// would make it a setext heading, and `1.` would join it.
		expect(under(ul([p()]))).toBe("- foo\n\n  -\n");
		expect(under(ol(1, [p()], [p(text("bar"))]))).toBe(
			"- foo\n\n  1.\n  2. bar\n",
		);
		// Each marker on the line counts, not only the first. Renderers read
		// these differently when they are straight under the paragraph.
		expect(under(ul([p(), ul([p()])]))).toBe("- foo\n\n  - +\n");
		expect(under(ul([p(), ol(2, [p(text("x"))])]))).toBe("- foo\n\n  - 2. x\n");
		expect(under(ul([p(), { type: "blockquote", content: [ul([p()])] }]))).toBe(
			"- foo\n\n  - > -\n",
		);
		// A line of markers ending in text can interrupt it.
		expect(under(ul([p(), ol(1, [p(text("bar"))])]))).toBe(
			"- foo\n  - 1. bar\n",
		);
	});

	it("writes a bullet list that opens a list item with +", () => {
		// Three empty items, each opening the next, would be `- - -` with one
		// bullet, which is a thematic break.
		expect(
			markdown([
				{
					type: "bulletList",
					content: [
						{
							type: "listItem",
							content: [
								p(),
								{
									type: "bulletList",
									content: [
										{
											type: "listItem",
											content: [
												p(),
												{
													type: "bulletList",
													content: [{ type: "listItem", content: [p()] }],
												},
											],
										},
									],
								},
							],
						},
					],
				},
			]),
		).toBe("- + +\n");
	});

	it("keeps two lists in a row apart", () => {
		const list = (item: string): ArticleBlockNode => ({
			type: "bulletList",
			content: [{ type: "listItem", content: [p(text(item))] }],
		});
		// The empty paragraph between them is dropped, so the second list
		// takes the other bullet rather than joining the first.
		expect(markdown([list("one"), p(), list("two")])).toBe("- one\n\n+ two\n");
	});

	it("drops empty blocks and trailing hard breaks, and breaks a heading with <br>", () => {
		expect(
			markdown([
				p(),
				p(text("  ")),
				p(text("text"), BREAK),
				{
					type: "heading",
					attrs: { level: 2 },
					content: [text("Two"), BREAK, text("lines", BOLD)],
				},
				{ type: "blockquote", content: [p()] },
				{ type: "heading", attrs: { level: 2 } },
			]),
		).toBe("text\n\n## Two<br>**lines**\n");
	});
});
