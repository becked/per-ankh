// What a paste or a drop puts in a guide, made to fit its tables. Only the
// editor imports this file.
//
// flattenPastedTables rewrites a pasted table into the grid a guide's table
// is (content.ts) before ProseMirror parses it. It is browser only, since it
// uses DOMParser.
//
// A table copied from a web page or a spreadsheet can merge cells, and can
// hold lists, quotes, headings or another table in a cell. ProseMirror keeps
// a merged cell's span on the editor's cell, which the save refuses. A list,
// quote, heading or table in a cell it moves out to after the table, and
// leaves the cell empty. So:
//
//   - A merged cell keeps its content in its first row and column. Every row
//     and column it covered gets an empty cell, so the cells after it stay in
//     their columns.
//   - Inside a cell, an element ProseMirror would read as a block the cell
//     cannot hold becomes a <div>. ProseMirror reads a <div> as a break
//     between paragraphs, so each list item, or each cell of a nested table,
//     becomes a paragraph of the cell.
//
// A caption needs nothing: ProseMirror already puts it before the table as a
// paragraph.
//
// cellSlice rewrites a paste or a drop into a cell, after ProseMirror has
// read it.

import {
	Fragment,
	Slice,
	type Node as PMNode,
	type Schema,
} from "@tiptap/pm/model";

// The tags in a cell that parse as a guide node a cell cannot hold. Left as
// they are, an <hr> would split the table in two, and the rest would move
// their text out of the table.
const CELL_BLOCK_SELECTOR =
	"ul, ol, li, blockquote, h2, h3, hr, table, thead, tbody, tfoot, tr, td, th";

function toDiv(el: Element): void {
	const div = el.ownerDocument.createElement("div");
	div.append(...el.childNodes);
	el.replaceWith(div);
}

// Every merged cell split into one cell per row and column it covered. The
// cell keeps its place, and the covered places get empty cells.
function unmerge(table: HTMLTableElement): void {
	const doc = table.ownerDocument;
	// For each column a cell from a row above still covers, how many more
	// rows it covers. A span ends with its row group (thead, tbody or
	// tfoot), as it does in the browser's table model.
	const covered = new Map<number, number>();
	let group: Element | null = null;
	const coversHere = (col: number): boolean => {
		const rows = covered.get(col) ?? 0;
		if (rows > 0) covered.set(col, rows - 1);
		return rows > 0;
	};

	for (const row of Array.from(table.rows)) {
		if (row.parentElement !== group) {
			group = row.parentElement;
			covered.clear();
		}
		const cells: HTMLTableCellElement[] = [];
		let col = 0;
		for (const cell of Array.from(row.cells)) {
			while (coversHere(col)) {
				cells.push(doc.createElement("td"));
				col++;
			}
			const colspan = cell.colSpan;
			// 0 spans to the end of the cell's row group.
			const rowspan = cell.rowSpan === 0 ? Infinity : cell.rowSpan;
			cell.removeAttribute("colspan");
			cell.removeAttribute("rowspan");
			cells.push(cell);
			for (let i = 0; i < colspan; i++) {
				if (i > 0) cells.push(doc.createElement("td"));
				if (rowspan > 1) covered.set(col + i, rowspan - 1);
			}
			col += colspan;
		}
		// Columns past the row's last cell that a cell above still covers,
		// and any column between them, so each covered place keeps its
		// column.
		const lastCovered = Math.max(
			-1,
			...[...covered].filter(([, rows]) => rows > 0).map(([c]) => c),
		);
		for (; col <= lastCovered; col++) {
			coversHere(col);
			cells.push(doc.createElement("td"));
		}
		row.replaceChildren(...cells);
	}
}

export function flattenPastedTables(html: string): string {
	if (!/<table\b/i.test(html)) return html;
	const doc = new DOMParser().parseFromString(html, "text/html");
	const tables = Array.from(doc.body.querySelectorAll("table")).filter(
		(table) => table.parentElement?.closest("table") == null,
	);
	for (const table of tables) {
		unmerge(table);
		for (const row of Array.from(table.rows)) {
			for (const cell of Array.from(row.cells)) {
				cell.querySelectorAll(CELL_BLOCK_SELECTOR).forEach(toDiv);
			}
		}
	}
	return doc.body.innerHTML;
}

// 1 when the slice's first or last textblock is open, so that it joins the
// paragraph at the cursor, as a paste of plain text does. Otherwise 0.
function textblockOpen(
	edge: PMNode | null,
	open: number,
	side: "first" | "last",
): number {
	let node = edge;
	for (let depth = 1; node != null && depth <= open; depth++) {
		if (node.isTextblock) return 1;
		node = side === "first" ? node.firstChild : node.lastChild;
	}
	return 0;
}

// Whether the slice holds an image or a divider. Neither has text for
// cellSlice to keep.
export function holdsLeafBlock(slice: Slice): boolean {
	let found = false;
	slice.content.descendants((node) => {
		if (node.isBlock && node.isLeaf) found = true;
		return !found;
	});
	return found;
}

// What a paste or a drop into a cell puts there. A cell holds text only, and
// anything else splits the table in two.
//
// A table and nothing else stays as it is: prosemirror-tables pastes its
// cells into the grid from the cursor. Empty paragraphs around it don't
// count, so a table copied from a guide with the line above or below it
// still fills the grid.
//
// Anything else becomes its text. Each paragraph, heading and cell in it
// becomes a paragraph of the cell. A divider or an image has no text, so
// nothing goes in for it.
export function cellSlice(slice: Slice, schema: Schema): Slice {
	const { paragraph } = schema.nodes;
	const nodes: PMNode[] = [];
	slice.content.forEach((node) => nodes.push(node));
	const blank = (node: PMNode) =>
		node.type === paragraph && node.content.size === 0;
	let first = 0;
	let end = nodes.length;
	while (first < end && blank(nodes[first])) first++;
	while (end > first && blank(nodes[end - 1])) end--;
	if (end - first === 1 && nodes[first].type.name === "table") {
		return new Slice(
			Fragment.from(nodes[first]),
			first === 0 ? slice.openStart : 0,
			end === nodes.length ? slice.openEnd : 0,
		);
	}

	const lines: PMNode[] = [];
	slice.content.descendants((node) => {
		if (!node.isTextblock) return true;
		lines.push(
			node.type === paragraph ? node : paragraph.create(null, node.content),
		);
		return false;
	});
	if (lines.length === 0) return Slice.empty;
	return new Slice(
		Fragment.from(lines),
		textblockOpen(slice.content.firstChild, slice.openStart, "first"),
		textblockOpen(slice.content.lastChild, slice.openEnd, "last"),
	);
}
