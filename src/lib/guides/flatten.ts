// A guide as the text gate reads it (issue #401): the title, the text nodes,
// and the URL of every link. This is the exact string the publish endpoint
// sends to Clef, and the format each file in the eval corpus
// (test-data/guides/) is written in, so a band fitted on the corpus is a band
// about what production sends.
//
// The format:
//
//   - the title, then a blank line;
//   - each paragraph, heading or list item on its own, separated by a blank
//     line;
//   - a hard break inside a block as a single newline;
//   - a link as its text followed by its URL in parentheses.
//
// Images contribute nothing. Their only text is the address, and the screenshot
// classifier already screened their content at upload.
//
// The Worker imports this module, so it stays free of browser APIs.

import type {
	GuideBlockNode,
	GuideDoc,
	GuideInlineNode,
	GuideListItemNode,
} from "./content";

function inlineText(nodes: GuideInlineNode[] | undefined): string {
	if (!nodes) return "";
	let out = "";
	// Consecutive text nodes under the same link mark are one link. Its URL is
	// written once, after the last of them, so a link with a bold word inside
	// it still reads "text (url)".
	let openHref: string | null = null;
	for (const node of nodes) {
		const href =
			node.type === "text"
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

function blockTexts(nodes: (GuideBlockNode | GuideListItemNode)[]): string[] {
	const out: string[] = [];
	for (const node of nodes) {
		switch (node.type) {
			case "paragraph":
			case "heading": {
				const text = inlineText(node.content);
				if (text.trim() !== "") out.push(text);
				break;
			}
			case "bulletList":
			case "orderedList":
			case "listItem":
			case "blockquote":
				out.push(...blockTexts(node.content));
				break;
			case "horizontalRule":
			case "image":
				break;
		}
	}
	return out;
}

export function flattenGuide(title: string, doc: GuideDoc): string {
	return [title.trim(), ...blockTexts(doc.content)].join("\n\n");
}
