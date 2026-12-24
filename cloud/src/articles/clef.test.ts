import { describe, expect, it } from "vitest";
import { DIRECTION, FAIL_AT, TEXT_QUESTION_IDS, textGateTripped } from "./clef";
import {
	flattenArticle,
	articleExcerpt,
} from "../../../src/lib/articles/flatten";
import type { ArticleDoc } from "../../../src/lib/articles/content";

describe("flattenArticle", () => {
	it("writes the title, blocks separated by blank lines, and links with their URLs", () => {
		const doc: ArticleDoc = {
			type: "doc",
			content: [
				{
					type: "heading",
					attrs: { level: 2 },
					content: [{ type: "text", text: "Opening" }],
				},
				{
					type: "paragraph",
					content: [
						{ type: "text", text: "Read " },
						{
							type: "text",
							text: "the ",
							marks: [{ type: "link", attrs: { href: "https://example.org" } }],
						},
						{
							type: "text",
							text: "wiki",
							marks: [
								{ type: "bold" },
								{ type: "link", attrs: { href: "https://example.org" } },
							],
						},
						{ type: "text", text: " first." },
						{ type: "hardBreak" },
						{ type: "text", text: "Then scout." },
					],
				},
				{
					type: "bulletList",
					content: [
						{
							type: "listItem",
							content: [
								{ type: "paragraph", content: [{ type: "text", text: "One" }] },
							],
						},
						{
							type: "listItem",
							content: [
								{ type: "paragraph", content: [{ type: "text", text: "Two" }] },
							],
						},
					],
				},
				{ type: "horizontalRule" },
				{
					type: "image",
					attrs: {
						src: "https://img.example/x.webp",
						width: null,
						height: null,
					},
				},
				{ type: "paragraph" },
			],
		};
		expect(flattenArticle("  An article ", doc)).toBe(
			"An article\n\nOpening\n\nRead the wiki (https://example.org) first.\nThen scout.\n\nOne\n\nTwo",
		);
	});

	it("writes a table one row to a line, and leaves out an empty one", () => {
		const cell = (...texts: string[]) => ({
			type: "tableCell" as const,
			content: texts.map((text) =>
				text === ""
					? { type: "paragraph" as const }
					: {
							type: "paragraph" as const,
							content: [{ type: "text" as const, text }],
						},
			),
		});
		const doc: ArticleDoc = {
			type: "doc",
			content: [
				{
					type: "table",
					content: [
						{ type: "tableRow", content: [cell("Turn"), cell("Build")] },
						{
							type: "tableRow",
							content: [cell("1"), cell("Scout", "", "Warrior")],
						},
						{ type: "tableRow", content: [cell("2"), cell("")] },
					],
				},
				{
					type: "table",
					content: [{ type: "tableRow", content: [cell(""), cell("")] }],
				},
				{ type: "paragraph", content: [{ type: "text", text: "After." }] },
			],
		};
		expect(flattenArticle("T", doc)).toBe(
			"T\n\nTurn | Build\n1 | Scout Warrior\n2 | \n\nAfter.",
		);
	});
});

describe("articleExcerpt", () => {
	const doc: ArticleDoc = {
		type: "doc",
		content: [
			{
				type: "heading",
				attrs: { level: 2 },
				content: [{ type: "text", text: "Opening" }],
			},
			{
				type: "paragraph",
				content: [
					{ type: "text", text: "Read " },
					{
						type: "text",
						text: "the wiki",
						marks: [{ type: "link", attrs: { href: "https://example.org" } }],
					},
					{ type: "text", text: " first." },
					{ type: "hardBreak" },
					{ type: "text", text: "Then scout." },
				],
			},
		],
	};

	it("joins the blocks on one line and leaves out headings and link URLs", () => {
		expect(articleExcerpt(doc, 200)).toBe("Read the wiki first. Then scout.");
	});

	it("cuts at a word and adds an ellipsis", () => {
		expect(articleExcerpt(doc, 18)).toBe("Read the wiki…");
	});

	it("leaves out tables, inside a quote too", () => {
		const cell = (text: string) => ({
			type: "tableCell" as const,
			content: [
				{
					type: "paragraph" as const,
					content: [{ type: "text" as const, text }],
				},
			],
		});
		const table = {
			type: "table" as const,
			content: [
				{ type: "tableRow" as const, content: [cell("Turn"), cell("Build")] },
				{ type: "tableRow" as const, content: [cell("1"), cell("Scout")] },
			],
		};
		const withTable: ArticleDoc = {
			type: "doc",
			content: [
				table,
				{ type: "blockquote", content: [table] },
				{ type: "paragraph", content: [{ type: "text", text: "After." }] },
			],
		};
		expect(articleExcerpt(withTable, 200)).toBe("After.");
	});
});

describe("textGateTripped", () => {
	const passing = Object.fromEntries(
		TEXT_QUESTION_IDS.map((id) => [
			id,
			DIRECTION[id] === "accept" ? FAIL_AT[id] : FAIL_AT[id] - 0.01,
		]),
	) as Record<(typeof TEXT_QUESTION_IDS)[number], number>;

	it("passes an article on the passing side of every threshold", () => {
		expect(textGateTripped(passing)).toEqual([]);
	});

	it("fails an accept question below its threshold and a reject question at it", () => {
		expect(
			textGateTripped({
				...passing,
				is_about_old_world: FAIL_AT.is_about_old_world - 0.01,
				contains_abuse: FAIL_AT.contains_abuse,
			}),
		).toEqual(["is_about_old_world", "contains_abuse"]);
	});
});
