// An article as Markdown (issue #447): the file in the author's export ZIP.
//
// A sibling of flatten.ts, under its rule: no browser APIs and no Tiptap
// imports, because the Worker builds the ZIP. Hand-written over the node list
// in content.ts rather than @tiptap/markdown, which #401 measured changing 6
// of 11 editor-shaped documents on a round trip.
//
// What Markdown cannot hold, and what is written instead:
//
//   - An image the author resized is an <img> tag carrying its width and
//     height. An image at its own size is ![](…).
//   - An ordered list keeps its start number. Its marker type (a, A, i, I) is
//     dropped: Markdown numbers in decimal only.
//   - Empty paragraphs and headings, the author's blank lines, are dropped.
//     Markdown has no empty block.
//   - A hard break is a backslash at the end of the line. A heading is one
//     line in Markdown, so a hard break inside one is <br>.
//   - Text that would read as Markdown is escaped: inline punctuation
//     wherever it is, and a block marker at the start of a line.
//   - Bold and italic go as ** and *. On some lines CommonMark would not
//     pair the * delimiters as written. On others a * would sit next to a
//     character renderers read differently, such as an arrow or an emoji.
//     Those lines' bold and italic are <strong> and <em> instead.
//     delimitersPlace decides which lines.
//   - A table is a GFM table, which CommonMark without the extension reads
//     as text. Its first row is the header row, as on the page. A cell is one
//     line, so its paragraphs and hard breaks are <br>.

import type {
	ArticleBlockNode,
	ArticleDoc,
	ArticleInlineNode,
	ArticleListItemNode,
	ArticleTableCellNode,
	ArticleTableNode,
	ArticleTextNode,
} from "./content";
import { escapeHtml } from "../utils/formatting";

// ---------- Text ----------

// Characters that start inline structure wherever they are: emphasis, code
// spans, links, autolinks and raw HTML, GFM strikethrough and tables, and a
// heading's closing #s.
export const INLINE_SPECIAL = /[\\`*_[\]<~|#]/g;

// An ampersand only matters where it starts an entity.
const ENTITY_START = /&(?=#?[A-Za-z0-9]+;)/g;

function escapeText(text: string): string {
	return text.replace(INLINE_SPECIAL, "\\$&").replace(ENTITY_START, "\\&");
}

// A block marker at the start of a line: a blockquote, a bullet, a setext
// underline or thematic break, or an ordered-list number. The other markers
// (#, *, _, ` and ~) are escaped wherever they are.
export function escapeLineStart(text: string): string {
	return text.replace(/^[>+=-]/, "\\$&").replace(/^(\d{1,9})([.)])/, "$1\\$2");
}

// Control characters and the space, which end a link destination.
// eslint-disable-next-line no-control-regex -- control characters are what this matches
const DESTINATION_END = /[\x00-\x20\x7f]/g;

// A link or image destination. A character that would end it is
// percent-encoded. A backslash or parenthesis is escaped instead, which keeps
// the address exactly as the author wrote it, and so is a pipe, which would
// end a table cell partway through a link.
function linkDestination(url: string): string {
	return url
		.replace(
			DESTINATION_END,
			(c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
		)
		.replace(/[\\()|]/g, "\\$&");
}

// ---------- Inline ----------

type Emphasis = "bold" | "italic";
// Italic first, so a run that turns both on at once opens italic outside
// bold: CommonMark reads `***x***` as <em><strong>, and the pairing check
// below would otherwise send it to HTML.
const EMPHASES: readonly Emphasis[] = ["italic", "bold"];

const DELIMITER: Record<Emphasis, string> = { bold: "**", italic: "*" };
const HTML_OPEN: Record<Emphasis, string> = {
	bold: "<strong>",
	italic: "<em>",
};
const HTML_CLOSE: Record<Emphasis, string> = {
	bold: "</strong>",
	italic: "</em>",
};

// A stretch of text with one set of marks.
interface Run {
	text: string;
	bold: boolean;
	italic: boolean;
	href: string | null;
}

function runOf(node: ArticleTextNode): Run {
	// A newline inside a text node renders as a space on the page. In the
	// file it would start a line, where a marker would turn into structure.
	const run: Run = {
		text: node.text.replace(/[\r\n]+/g, " "),
		bold: false,
		italic: false,
		href: null,
	};
	for (const mark of node.marks ?? []) {
		if (mark.type === "link") run.href = mark.attrs.href;
		else run[mark.type] = true;
	}
	return run;
}

function sameMarks(a: Run, b: Run): boolean {
	return a.bold === b.bold && a.italic === b.italic && a.href === b.href;
}

// Inline content before it is written out. A closing delimiter names the
// opening one it was written for, which is what the pairing check compares.
// `html` is markup written as it is, never escaped.
interface OpenToken {
	kind: "open";
	mark: Emphasis;
}
interface CloseToken {
	kind: "close";
	mark: Emphasis;
	opener: OpenToken;
}
type DelimiterToken = OpenToken | CloseToken;
type Token =
	| { kind: "text"; text: string }
	| { kind: "html"; html: string }
	| DelimiterToken
	| { kind: "linkOpen" }
	| { kind: "linkClose"; href: string };

function isDelimiter(token: Token): token is DelimiterToken {
	return token.kind === "open" || token.kind === "close";
}

function firstChar(text: string): string {
	return String.fromCodePoint(text.codePointAt(0) ?? 0);
}

function lastChar(text: string): string {
	const pair = text.slice(-2);
	return /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(pair) ? pair : text.slice(-1);
}

// The character a token starts or ends with once written.
function tokenEdge(token: Token, side: "first" | "last"): string {
	switch (token.kind) {
		case "text":
			return side === "first" ? firstChar(token.text) : lastChar(token.text);
		case "html":
			return side === "first" ? firstChar(token.html) : lastChar(token.html);
		case "linkOpen":
			return "[";
		case "linkClose":
			return side === "first" ? "]" : ")";
		case "open":
		case "close":
			return "*";
	}
}

// How far a mark opened at run `from` reaches: the index of the first later
// run without it. Whitespace-only runs neither carry nor end a mark, because
// whitespace is written outside the delimiters.
function reach(runs: Run[], from: number, mark: Emphasis): number {
	let i = from;
	while (i < runs.length && (runs[i][mark] || runs[i].text.trim() === "")) i++;
	return i;
}

// The bold and italic of runs that share one link (or none), as tokens.
// Whitespace at a run's edge is written outside any delimiter that opens or
// closes there, because `**text **` does not close in Markdown. A mark that
// lasts longer opens first, so it nests outside the shorter one.
function emphasisTokens(runs: Run[], tokens: Token[]): void {
	let open: OpenToken[] = [];
	let space = "";
	runs.forEach((run, i) => {
		const start = run.text.length - run.text.trimStart().length;
		const end = run.text.trimEnd().length;
		if (start >= end) {
			space += run.text;
			return;
		}
		space += run.text.slice(0, start);
		const wanted = EMPHASES.filter((mark) => run[mark]);
		// Markdown closes the innermost mark first, so dropping an outer mark
		// closes everything inside it too, and what continues reopens below.
		const dropped = open.findIndex(({ mark }) => !wanted.includes(mark));
		if (dropped !== -1) {
			for (const opener of open.slice(dropped).reverse()) {
				tokens.push({ kind: "close", mark: opener.mark, opener });
			}
			open = open.slice(0, dropped);
		}
		if (space !== "") tokens.push({ kind: "text", text: space });
		const opening = wanted
			.filter((mark) => !open.some((o) => o.mark === mark))
			.sort((a, b) => reach(runs, i, b) - reach(runs, i, a));
		for (const mark of opening) {
			const opener: OpenToken = { kind: "open", mark };
			tokens.push(opener);
			open.push(opener);
		}
		tokens.push({ kind: "text", text: escapeText(run.text.slice(start, end)) });
		space = run.text.slice(end);
	});
	for (const opener of [...open].reverse()) {
		tokens.push({ kind: "close", mark: opener.mark, opener });
	}
	if (space !== "") tokens.push({ kind: "text", text: space });
}

// Unicode whitespace as CommonMark defines it.
function isWhitespace(ch: string): boolean {
	return /[\t\n\f\r\p{Zs}]/u.test(ch);
}

// Punctuation every renderer agrees on: ASCII punctuation, and Unicode
// punctuation in the Basic Multilingual Plane.
function isPunctuation(ch: string): boolean {
	return /[!-/:-@[-`{-~]/.test(ch) || (ch.length === 1 && /\p{P}/u.test(ch));
}

// A character renderers disagree on: CommonMark 0.31 counts symbols as
// punctuation and earlier versions do not, and some parsers read a character
// outside the BMP one UTF-16 unit at a time, so miss what it is.
function isAmbiguous(ch: string): boolean {
	return /[\p{P}\p{S}]/u.test(ch) && !isPunctuation(ch);
}

// One run of * delimiters as written: the marks it opens (outermost first)
// or closes (innermost first), and the characters on either side of it.
interface DelimiterRun {
	marks: DelimiterToken[];
	before: string;
	after: string;
}

// Whether CommonMark's delimiter algorithm ("process emphasis" in the spec)
// pairs every delimiter in `runs` with the one it was written for. A run that
// can both open and close, or the rule of three, can pair them differently:
// `*"a"*,` closes where written, but which closer a run between two letters
// or two punctuation marks takes depends on everything around it.
function pairsAsWritten(runs: DelimiterRun[]): boolean {
	const stack = runs.map(({ marks, before, after }) => {
		const length = marks.reduce((n, m) => n + DELIMITER[m.mark].length, 0);
		return {
			marks: [...marks],
			length,
			left: length,
			canOpen:
				!isWhitespace(after) &&
				(!isPunctuation(after) ||
					isWhitespace(before) ||
					isPunctuation(before)),
			canClose:
				!isWhitespace(before) &&
				(!isPunctuation(before) || isWhitespace(after) || isPunctuation(after)),
		};
	});
	for (let c = 0; c < stack.length; c++) {
		const closer = stack[c];
		if (!closer.canClose) continue;
		while (closer.left > 0) {
			let o = c - 1;
			for (; o >= 0; o--) {
				const opener = stack[o];
				if (!opener.canOpen || opener.left === 0) continue;
				const ruleOfThree =
					(opener.canClose || closer.canOpen) &&
					(opener.length + closer.length) % 3 === 0 &&
					!(opener.length % 3 === 0 && closer.length % 3 === 0);
				if (!ruleOfThree) break;
			}
			if (o < 0) break;
			const opener = stack[o];
			// Delimiters between the pair are left as literal text.
			if (stack.slice(o + 1, c).some((run) => run.left > 0)) return false;
			const use = closer.left >= 2 && opener.left >= 2 ? 2 : 1;
			const opened = opener.marks.pop();
			const closed = closer.marks.shift();
			if (
				opened?.kind !== "open" ||
				closed?.kind !== "close" ||
				closed.opener !== opened ||
				DELIMITER[opened.mark].length !== use
			) {
				return false;
			}
			opener.left -= use;
			closer.left -= use;
		}
	}
	return stack.every((run) => run.left === 0);
}

// Whether a line's bold and italic can be written as * delimiters: every
// delimiter pairs as written, and none sits next to a character renderers
// read differently. Emphasis inside a link is paired apart from the emphasis
// around it, as CommonMark does. A closing run straight before an opening run
// would be read as one run, so that fails outright.
function delimitersPlace(tokens: Token[]): boolean {
	const groups: DelimiterRun[][] = [[]];
	let i = 0;
	while (i < tokens.length) {
		const token = tokens[i];
		if (!isDelimiter(token)) {
			if (token.kind === "linkOpen" || token.kind === "linkClose") {
				groups.push([]);
			}
			i++;
			continue;
		}
		let j = i;
		while (j < tokens.length && tokens[j].kind === token.kind) j++;
		const next = tokens[j];
		if (next != null && isDelimiter(next)) return false;
		const before = i > 0 ? tokenEdge(tokens[i - 1], "last") : " ";
		const after = next != null ? tokenEdge(next, "first") : " ";
		if (isAmbiguous(before) || isAmbiguous(after)) return false;
		groups[groups.length - 1].push({
			marks: tokens.slice(i, j).filter(isDelimiter),
			before,
			after,
		});
		i = j;
	}
	return groups.every((runs) => pairsAsWritten(runs));
}

// Inline content as written into the file: bold and italic as * delimiters
// where they pair as written, and as <strong> and <em> otherwise.
function writeInline(tokens: Token[]): string {
	const html = !delimitersPlace(tokens);
	return tokens
		.map((token) => {
			switch (token.kind) {
				case "text":
					return token.text;
				case "html":
					return token.html;
				case "open":
					return html ? HTML_OPEN[token.mark] : DELIMITER[token.mark];
				case "close":
					return html ? HTML_CLOSE[token.mark] : DELIMITER[token.mark];
				case "linkOpen":
					return "[";
				case "linkClose":
					return `](${linkDestination(token.href)})`;
			}
		})
		.join("");
}

// Whitespace at either end of a line: Markdown drops it, and four leading
// spaces would start a code block.
function trimRuns(runs: Run[]): Run[] {
	const out = runs.map((run) => ({ ...run }));
	while (out.length > 0) {
		out[0].text = out[0].text.trimStart();
		if (out[0].text !== "") break;
		out.shift();
	}
	while (out.length > 0) {
		const last = out[out.length - 1];
		last.text = last.text.trimEnd();
		if (last.text !== "") break;
		out.pop();
	}
	return out;
}

// One line of inline content, the text between two hard breaks, as tokens.
// `lineStart` is whether the line begins a line of the file, where a block
// marker in the text has to be escaped.
function lineTokens(line: Run[], lineStart: boolean): Token[] {
	const runs: Run[] = [];
	for (const run of trimRuns(line)) {
		const prev = runs[runs.length - 1];
		if (prev && sameMarks(prev, run)) prev.text += run.text;
		else runs.push(run);
	}

	// A link is the outermost mark. Bold and italic close at its edges and
	// open again inside it, which reads the same.
	const tokens: Token[] = [];
	for (let i = 0; i < runs.length;) {
		const href = runs[i].href;
		let j = i;
		while (j < runs.length && runs[j].href === href) j++;
		if (href != null) {
			// `![` would make the link an image.
			const prev = tokens[tokens.length - 1];
			if (prev?.kind === "text" && prev.text.endsWith("!")) {
				prev.text = `${prev.text.slice(0, -1)}\\!`;
			}
			tokens.push({ kind: "linkOpen" });
		}
		emphasisTokens(runs.slice(i, j), tokens);
		if (href != null) tokens.push({ kind: "linkClose", href });
		i = j;
	}

	const first = tokens[0];
	if (lineStart && first?.kind === "text") {
		first.text = escapeLineStart(first.text);
	}
	return tokens;
}

// A block's inline content, split at its hard breaks. Leading and trailing
// hard breaks are dropped: a backslash at the end of a block is a literal
// one.
function inlineLines(
	nodes: ArticleInlineNode[] | undefined,
	lineStart: boolean,
): Token[][] {
	const lines: Run[][] = [[]];
	for (const node of nodes ?? []) {
		if (node.type === "hardBreak") lines.push([]);
		else lines[lines.length - 1].push(runOf(node));
	}
	const out = lines.map((line) => lineTokens(line, lineStart));
	while (out.length > 0 && out[0].length === 0) out.shift();
	while (out.length > 0 && out[out.length - 1].length === 0) out.pop();
	return out;
}

// Inline content on one line, as a heading or a table cell is, with <br>
// where the author broke it. Written as one piece, because a delimiter beside
// a <br> has the tag's bracket beside it rather than the start or end of a
// line.
function singleLine(nodes: ArticleInlineNode[] | undefined): string {
	const lines = inlineLines(nodes, false);
	return writeInline(
		lines.flatMap((line, i) =>
			i === 0 ? line : [{ kind: "html", html: "<br>" } as const, ...line],
		),
	);
}

// ---------- Blocks ----------

type ImagePath = (src: string) => string;

// Every line after the first indented by `width`, as a list item's content
// is. Blank lines stay blank.
function indent(text: string, width: number): string {
	const pad = " ".repeat(width);
	return text
		.split("\n")
		.map((line, i) => (i === 0 || line === "" ? line : pad + line))
		.join("\n");
}

function listMarkdown(
	items: ArticleListItemNode[],
	marker: (index: number) => string,
	imagePath: ImagePath,
): string {
	const rendered = items.map((item, i) => {
		const { text, loose } = containerMarkdown(item.content, imagePath, true);
		const m = marker(i);
		return {
			text: text === "" ? m : `${m} ${indent(text, m.length + 1)}`,
			loose,
		};
	});
	// Tight unless an item already holds a blank line, which makes the whole
	// list loose whatever separates the items.
	const separator = rendered.some((item) => item.loose) ? "\n\n" : "\n";
	return rendered.map((item) => item.text).join(separator);
}

// A cell's paragraphs as one run of inline content, a hard break between
// each two.
function cellInline(cell: ArticleTableCellNode): ArticleInlineNode[] {
	return cell.content.flatMap((p, i) =>
		i === 0 ? (p.content ?? []) : [{ type: "hardBreak" }, ...(p.content ?? [])],
	);
}

function tableMarkdown(table: ArticleTableNode): string {
	const line = (cells: string[]): string => `| ${cells.join(" | ")} |`;
	const [header, ...body] = table.content.map((row) =>
		line(row.content.map((cell) => singleLine(cellInline(cell)))),
	);
	const delimiter = line(table.content[0].content.map(() => "---"));
	return [header, delimiter, ...body].join("\n");
}

function blockMarkdown(
	node: ArticleBlockNode,
	imagePath: ImagePath,
	alternate: boolean,
): string {
	switch (node.type) {
		case "paragraph":
			return inlineLines(node.content, true).map(writeInline).join("\\\n");
		case "heading": {
			const text = singleLine(node.content);
			return text === "" ? "" : `${"#".repeat(node.attrs.level)} ${text}`;
		}
		// Two lists of one kind in a row would merge into one list, so the
		// second takes the other bullet or the other number delimiter.
		// containerMarkdown also sets `alternate` on a bullet list that opens
		// a list item.
		case "bulletList":
			return listMarkdown(
				node.content,
				() => (alternate ? "+" : "-"),
				imagePath,
			);
		case "orderedList": {
			const delimiter = alternate ? ")" : ".";
			return listMarkdown(
				node.content,
				(i) => `${node.attrs.start + i}${delimiter}`,
				imagePath,
			);
		}
		case "blockquote": {
			const { text } = containerMarkdown(node.content, imagePath, false);
			if (text === "") return "";
			return text
				.split("\n")
				.map((line) => (line === "" ? ">" : `> ${line}`))
				.join("\n");
		}
		// *** rather than ---: `- ---` is itself a thematic break, where
		// `- ***` is a list item holding one.
		case "horizontalRule":
			return "***";
		case "image": {
			const { src, width, height } = node.attrs;
			const path = imagePath(src);
			if (width == null && height == null) {
				return `![](${linkDestination(path)})`;
			}
			const size = [
				width != null ? ` width="${width}"` : "",
				height != null ? ` height="${height}"` : "",
			].join("");
			return `<img src="${escapeHtml(path)}" alt=""${size}>`;
		}
		case "table":
			return tableMarkdown(node);
	}
}

// A list or blockquote marker, as a word at the start of a written line.
const LINE_MARKER = /^(?:[-+>]|\d{1,9}[.)])$/;

// Whether a list, written as `md`, may follow a paragraph with no blank line
// between. Every list marker that opens its first line must be a bullet or
// the number 1, and the line must hold more than markers: an empty item is
// its marker alone. Otherwise the line reads as more of the paragraph, as a
// setext underline, or differently in different renderers. Text never starts
// with a marker (escapeLineStart), so each marker-shaped word at the start of
// the line is a real one.
function interruptsParagraph(node: ArticleBlockNode, md: string): boolean {
	if (node.type !== "bulletList" && node.type !== "orderedList") return false;
	const words = md.split("\n", 1)[0].split(" ");
	const markerCount = words.findIndex((word) => !LINE_MARKER.test(word));
	if (markerCount === -1) return false;
	return words
		.slice(0, markerCount)
		.every((marker) => !/^\d/.test(marker) || /^1[.)]$/.test(marker));
}

// The blocks of one container: the document, a blockquote or a list item.
// Blocks are separated by a blank line, except a list that can interrupt a
// paragraph (interruptsParagraph) straight after one in a list item, which
// keeps the outer list tight. `loose` is whether a blank line was written.
function containerMarkdown(
	nodes: ArticleBlockNode[],
	imagePath: ImagePath,
	inListItem: boolean,
): { text: string; loose: boolean } {
	let text = "";
	let loose = false;
	let prev: { node: ArticleBlockNode; alternate: boolean } | null = null;
	for (const node of nodes) {
		// A bullet list that opens a list item takes `+`. Empty items that
		// each open the next would otherwise write `- - -`, a thematic break.
		const alternate: boolean =
			prev == null
				? inListItem && node.type === "bulletList"
				: prev.node.type === node.type && !prev.alternate;
		const md = blockMarkdown(node, imagePath, alternate);
		if (md === "") continue;
		if (prev != null) {
			const tight =
				inListItem &&
				prev.node.type === "paragraph" &&
				interruptsParagraph(node, md);
			text += tight ? "\n" : "\n\n";
			if (!tight) loose = true;
		}
		text += md;
		prev = { node, alternate };
	}
	return { text, loose };
}

// The article as one Markdown file: the title as its h1, then the document. An
// untitled draft has no h1. `imagePath` turns an image's `src` into the
// address the file links to.
export function articleMarkdown(
	title: string,
	doc: ArticleDoc,
	imagePath: ImagePath,
): string {
	const heading = singleLine([{ type: "text", text: title }]);
	const parts = [
		heading === "" ? "" : `# ${heading}`,
		containerMarkdown(doc.content, imagePath, false).text,
	].filter((part) => part !== "");
	return `${parts.join("\n\n")}\n`;
}
