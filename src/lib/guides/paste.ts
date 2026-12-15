// Pasted HTML, rewritten before ProseMirror parses it: a pasted table into
// the grid a guide's table is (content.ts), and a paste into a cell into
// paragraphs. Browser only: it uses DOMParser, and only the editor imports
// it.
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
// Pasted into a cell, a list, quote, heading or rule outside a pasted table
// also becomes paragraphs of the cell. Left as it is, it splits the table in
// two. A pasted table stays whole, so prosemirror-tables can paste its cells
// into the grid.

// The tags that parse as a guide block a cell cannot hold, other than a
// table's own.
const BLOCK_SELECTOR = "ul, ol, li, blockquote, h2, h3, hr";

// The tags in a pasted cell that parse as a guide node a cell cannot hold.
// Left as they are, an <hr> would split the table in two, and the rest would
// move their text out of the table.
const CELL_BLOCK_SELECTOR = `${BLOCK_SELECTOR}, table, thead, tbody, tfoot, tr, td, th`;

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

// `intoCell` is whether the paste or drop lands in a table cell.
export function flattenPasted(html: string, intoCell: boolean): string {
	if (!intoCell && !/<table\b/i.test(html)) return html;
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
	// The blocks inside pasted cells are <div>s by now, so these are the ones
	// outside a pasted table.
	if (intoCell) doc.body.querySelectorAll(BLOCK_SELECTOR).forEach(toDiv);
	return doc.body.innerHTML;
}
