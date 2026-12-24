// An article as the text gate reads it (issue #401): the title, the text nodes,
// and the URL of every link. This is the exact string the publish endpoint
// sends to Clef, and the format each file in the eval corpus
// (test-data/articles/) is written in, so a band fitted on the corpus is a band
// about what production sends.
//
// The format:
//
//   - the title, then a blank line;
//   - each paragraph, heading or list item on its own, separated by a blank
//     line;
//   - a hard break inside a block as a single newline;
//   - a link as its text followed by its URL in parentheses;
//   - a table as one block, one row to a line, with ` | ` between the cells.
//     A cell's paragraphs and hard breaks are spaces.
//
// Images contribute nothing. Their only text is the address, and the screenshot
// classifier already screened their content at upload.
//
// articleExcerpt reads the same text on one line, without the title, the
// top-level headings, tables and link URLs. It is what a reader sees of an article
// before opening it, such as on an article card or in a link preview. It is not
// sent to Clef, so it can change without re-running the eval.
//
// The Worker imports this module, so it stays free of browser APIs.

import type {
	ArticleBlockNode,
	ArticleDoc,
	ArticleInlineNode,
	ArticleListItemNode,
	ArticleTableNode,
} from "./content";

function inlineText(
	nodes: ArticleInlineNode[] | undefined,
	linkUrls: boolean,
): string {
	if (!nodes) return "";
	let out = "";
	// Consecutive text nodes under the same link mark are one link. Its URL is
	// written once, after the last of them, so a link with a bold word inside
	// it still reads "text (url)".
	let openHref: string | null = null;
	for (const node of nodes) {
		const href =
			linkUrls && node.type === "text"
				? (node.marks?.find((m) => m.type === "link")?.attrs.href ?? null)
				: null;
		if (openHref != null && href !== openHref) {
			out += ` (${openHref})`;
		}
		openHref = href;
		out += node.type === "text" ? node.text : "\n";
	}
	if (openHref != null) out += ` (${openHref})`;
	return out;
}

// A table's text, or "" when every cell is empty.
function tableText(table: ArticleTableNode): string {
	const rows = table.content.map((row) =>
		row.content.map((cell) =>
			cell.content
				.map((p) => inlineText(p.content, true))
				.join(" ")
				.replace(/\s+/g, " ")
				.trim(),
		),
	);
	if (rows.every((cells) => cells.every((text) => text === ""))) return "";
	return rows.map((cells) => cells.join(" | ")).join("\n");
}

// `full` is the text Clef reads. Without it, tables and link URLs are left out.
function blockTexts(
	nodes: (ArticleBlockNode | ArticleListItemNode)[],
	full: boolean,
): string[] {
	const out: string[] = [];
	for (const node of nodes) {
		switch (node.type) {
			case "paragraph":
			case "heading": {
				const text = inlineText(node.content, full);
				if (text.trim() !== "") out.push(text);
				break;
			}
			case "bulletList":
			case "orderedList":
			case "listItem":
			case "blockquote":
				out.push(...blockTexts(node.content, full));
				break;
			case "table": {
				const text = full ? tableText(node) : "";
				if (text !== "") out.push(text);
				break;
			}
			case "horizontalRule":
			case "image":
				break;
		}
	}
	return out;
}

export function flattenArticle(title: string, doc: ArticleDoc): string {
	return [title.trim(), ...blockTexts(doc.content, true)].join("\n\n");
}

// The article's opening text on one line, at most `maxChars` and an ellipsis,
// cut at the last space. When that space falls in the first half of
// `maxChars`, the cut is mid-word instead.
//
// Top-level headings are left out. Joined onto the paragraph after them with a
// space, a heading reads as the start of that paragraph's first sentence
// ("Summary Slow, Medium, and Fast are…"). A heading inside a list or a quote
// is still read.
//
// Tables are left out too. On one line their cells run together with no sign
// of which column each belongs to.
export function articleExcerpt(doc: ArticleDoc, maxChars: number): string {
	const prose = doc.content.filter((node) => node.type !== "heading");
	const text = blockTexts(prose, false).join(" ").replace(/\s+/g, " ").trim();
	if (text.length <= maxChars) return text;
	const cut = text.slice(0, maxChars);
	const space = cut.lastIndexOf(" ");
	return `${(space > maxChars / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
