// What an article document may contain, and the limits on it (issue #401).
//
// This is the one list of allowed nodes and marks. The editor's extension list
// (editor-extensions.ts) is checked against it by a test that builds the
// Tiptap schema and compares names, and the Worker's valibot schema
// (cloud/src/schemas/article.ts) keys one schema per node off it. A node added
// to the editor and not here fails that test; a node added here and not to the
// validator fails to compile.
//
// No browser APIs and no Tiptap imports: the Worker imports this module, the
// way it imports src/lib/screenshots/stored-variant.ts.

export const ARTICLE_NODE_TYPES = [
	"doc",
	"paragraph",
	"text",
	"heading",
	"bulletList",
	"orderedList",
	"listItem",
	"blockquote",
	"horizontalRule",
	"hardBreak",
	"image",
	"table",
	"tableRow",
	"tableCell",
] as const;

export type ArticleNodeType = (typeof ARTICLE_NODE_TYPES)[number];

export const ARTICLE_MARK_TYPES = ["bold", "italic", "link"] as const;

// The article's title is the page's h1, so a section heading starts at h2.
export const ARTICLE_HEADING_LEVELS = [2, 3] as const;

type ArticleHeadingLevel = (typeof ARTICLE_HEADING_LEVELS)[number];

// A link may only point at a web page. The validator refuses any other scheme,
// because ProseMirror's own schema check accepts `javascript:` as an href.
const ARTICLE_LINK_PROTOCOLS = ["http", "https"] as const;

// Long enough for any real page address, short enough that a link cannot
// carry a payload.
const ARTICLE_HREF_MAX = 2048;

// Whether `value` is a link the article may carry. The editor's link extension
// and the Worker's validator both call this, so the editor never creates a
// link the save would refuse.
export function isArticleLinkHref(value: string): boolean {
	if (value.length > ARTICLE_HREF_MAX) return false;
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return false;
	}
	return (ARTICLE_LINK_PROTOCOLS as readonly string[]).includes(
		url.protocol.replace(/:$/, ""),
	);
}

// The order a list's marker is written in. Tiptap's ordered list carries
// `type` as the HTML `type` attribute; null is the default decimal marker.
export const ARTICLE_ORDERED_LIST_TYPES = ["1", "a", "A", "i", "I"] as const;

// ---------- Limits ----------
//
// Starting values from the issue, expected to change. The editor reads them to
// refuse input early; the Worker enforces them.

export const ARTICLE_TITLE_MAX = 100;

// What an article is called where its title shows before it has one, such as its
// draft card. Only a draft can be untitled, since
// publishing needs a title.
export function articleDisplayTitle(title: string): string {
	return title || "Untitled article";
}

// Counted over text nodes only: the characters the author typed. Link URLs and
// the title are not counted.
export const ARTICLE_TEXT_MAX = 30_000;

// The refusal for an article over ARTICLE_TEXT_MAX. The Worker's save sends it,
// and the editor's Publish shows it without a round trip.
export const ARTICLE_TOO_LONG_MESSAGE = `An article is ${ARTICLE_TEXT_MAX.toLocaleString("en-US")} characters or fewer`;

// Counted over stored image rows, which includes an image the author removed
// from the document until the nightly sweep deletes it.
export const ARTICLE_IMAGES_MAX = 20;

// Articles that have never been published, per account.
export const ARTICLE_DRAFTS_MAX = 10;

// The largest width or height an author can resize an image to, in CSS px.
// Above the reading column on any screen; the renderer caps the width at the
// column anyway.
export const ARTICLE_IMAGE_MAX_DIMENSION = 4096;

// How deep blocks may nest. A blockquote inside a list inside a blockquote is
// legitimate; a thousand levels is a request built to exhaust the stack of
// the validator or the recursive renderer.
export const ARTICLE_MAX_DEPTH = 24;

// ---------- The document shape ----------
//
// The JSON Tiptap's `getJSON()` produces, narrowed to the allowed nodes and to
// the attributes the validator keeps. The renderer reads this type, and the
// validator's output is assignable to it.

interface ArticleLinkMark {
	type: "link";
	attrs: { href: string };
}

interface ArticleFormatMark {
	type: "bold" | "italic";
}

export type ArticleMark = ArticleLinkMark | ArticleFormatMark;

export interface ArticleTextNode {
	type: "text";
	text: string;
	marks?: ArticleMark[];
}

interface ArticleHardBreakNode {
	type: "hardBreak";
}

export type ArticleInlineNode = ArticleTextNode | ArticleHardBreakNode;

export interface ArticleParagraphNode {
	type: "paragraph";
	content?: ArticleInlineNode[];
}

interface ArticleHeadingNode {
	type: "heading";
	attrs: { level: ArticleHeadingLevel };
	content?: ArticleInlineNode[];
}

export interface ArticleListItemNode {
	type: "listItem";
	content: ArticleBlockNode[];
}

interface ArticleBulletListNode {
	type: "bulletList";
	content: ArticleListItemNode[];
}

export interface ArticleOrderedListNode {
	type: "orderedList";
	attrs: {
		start: number;
		type: (typeof ARTICLE_ORDERED_LIST_TYPES)[number] | null;
	};
	content: ArticleListItemNode[];
}

interface ArticleBlockquoteNode {
	type: "blockquote";
	content: ArticleBlockNode[];
}

interface ArticleHorizontalRuleNode {
	type: "horizontalRule";
}

// Only the address and the size. Tiptap's image also carries `alt` and
// `title`; the editor has no control for either, and text the gate does not
// read must not reach the page, so the validator drops both.
interface ArticleImageNode {
	type: "image";
	attrs: { src: string; width: number | null; height: number | null };
}

// A plain grid. The first row is the header, by position: there is no header
// cell node, so every table has exactly one header row and an article's table is
// always a GFM table. A cell holds paragraphs only, and never spans more than
// one row or column. Every row has the same number of cells.
export interface ArticleTableCellNode {
	type: "tableCell";
	content: ArticleParagraphNode[];
}

export interface ArticleTableRowNode {
	type: "tableRow";
	content: ArticleTableCellNode[];
}

export interface ArticleTableNode {
	type: "table";
	content: ArticleTableRowNode[];
}

export type ArticleBlockNode =
	| ArticleParagraphNode
	| ArticleHeadingNode
	| ArticleBulletListNode
	| ArticleOrderedListNode
	| ArticleBlockquoteNode
	| ArticleHorizontalRuleNode
	| ArticleImageNode
	| ArticleTableNode;

export interface ArticleDoc {
	type: "doc";
	content: ArticleBlockNode[];
}

// A new article's working copy: one empty paragraph, the document Tiptap creates
// for an empty editor.
export const EMPTY_ARTICLE_DOC: ArticleDoc = {
	type: "doc",
	content: [{ type: "paragraph" }],
};

// ---------- Walks ----------

type AnyArticleNode =
	| ArticleDoc
	| ArticleBlockNode
	| ArticleInlineNode
	| ArticleListItemNode
	| ArticleTableRowNode
	| ArticleTableCellNode;

function childrenOf(node: AnyArticleNode): AnyArticleNode[] {
	return "content" in node && Array.isArray(node.content) ? node.content : [];
}

// Characters the author typed, which is what ARTICLE_TEXT_MAX limits.
export function articleTextLength(doc: ArticleDoc): number {
	let total = 0;
	const walk = (node: AnyArticleNode): void => {
		if (node.type === "text") total += node.text.length;
		for (const child of childrenOf(node)) walk(child);
	};
	walk(doc);
	return total;
}

// Every image `src` in the document, in document order, duplicates included.
export function articleImageSources(doc: ArticleDoc): string[] {
	const sources: string[] = [];
	const walk = (node: AnyArticleNode): void => {
		if (node.type === "image") sources.push(node.attrs.src);
		for (const child of childrenOf(node)) walk(child);
	};
	walk(doc);
	return sources;
}
