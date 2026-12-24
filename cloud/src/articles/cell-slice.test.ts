import { getSchema } from "@tiptap/core";
import { Fragment, type Node, Slice } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { CellSelection, handlePaste } from "@tiptap/pm/tables";
import { dropPoint } from "@tiptap/pm/transform";
import type { EditorView } from "@tiptap/pm/view";
import { describe, expect, it } from "vitest";
import { articleSchemaExtensions } from "../../../src/lib/articles/editor-extensions";
import {
	cellSlice,
	dropsWhole,
	holdsLeafBlock,
} from "../../../src/lib/articles/cell-slice";

// What a paste or a drop into a table cell puts there. The schema is the
// editor's, built in Node as editor-schema.test.ts builds it.

const schema = getSchema(articleSchemaExtensions);
const { nodes } = schema;

const p = (...inline: Node[]): Node => nodes.paragraph.create(null, inline);
const text = (value: string): Node => schema.text(value);
const row = (...cells: string[]): Node =>
	nodes.tableRow.create(
		null,
		cells.map((cell) => nodes.tableCell.create(null, p(text(cell)))),
	);
const table = (...rows: Node[]): Node => nodes.table.create(null, rows);
const slice = (content: Node[], openStart: number, openEnd: number): Slice =>
	new Slice(Fragment.from(content), openStart, openEnd);
const bullets = (item: string): Node =>
	nodes.bulletList.create(null, nodes.listItem.create(null, p(text(item))));

// A two-by-two table holding a, b, c and d, with the cursor after the "c".
function cursorAfterC(): EditorState {
	const doc = nodes.doc.create(null, table(row("a", "b"), row("c", "d")));
	let cursor = -1;
	doc.descendants((node, pos) => {
		if (node.text === "c") cursor = pos + 1;
	});
	return EditorState.create({
		doc,
		selection: TextSelection.create(doc, cursor),
	});
}

// The position of the cell holding `value`.
function cellAt(doc: Node, value: string): number {
	let at = -1;
	doc.descendants((node, pos) => {
		if (node.type === nodes.tableCell && node.textContent === value) at = pos;
	});
	return at;
}

// The text of every cell, row by row, and the document's top-level nodes.
function read(doc: Node): { top: string[]; rows: string[][] } {
	const top: string[] = [];
	doc.forEach((node) => top.push(node.type.name));
	const rows: string[][] = [];
	doc.firstChild?.forEach((tableRow) => {
		const cells: string[] = [];
		tableRow.forEach((cell) => {
			const lines: string[] = [];
			cell.forEach((line) => lines.push(line.textContent));
			cells.push(lines.join(" / "));
		});
		rows.push(cells);
	});
	return { top, rows };
}

// What ProseMirror does with a slice no plugin takes: it replaces the
// selection with it.
function insert(state: EditorState, content: Slice): Node {
	return state.apply(state.tr.replaceSelection(content)).doc;
}

// What ProseMirror does with a drop (handleDrop in prosemirror-view): it
// inserts the slice at the drop point nearest the pointer, here the
// cursor's place. prosemirror-tables has no drop handler.
function drop(state: EditorState, content: Slice): Node {
	const pointer = state.selection.from;
	const at = dropPoint(state.doc, pointer, content) ?? pointer;
	const tr = state.tr;
	if (
		content.openStart === 0 &&
		content.openEnd === 0 &&
		content.content.childCount === 1 &&
		content.content.firstChild != null
	) {
		tr.replaceRangeWith(at, at, content.content.firstChild);
	} else {
		tr.replaceRange(at, at, content);
	}
	return state.apply(tr).doc;
}

// What prosemirror-tables does with a paste: it fills the grid with a paste
// of cells, and leaves any other paste to ProseMirror (null).
function tablePaste(state: EditorState, content: Slice): Node | null {
	let after: Node | null = null;
	const view = {
		state,
		dispatch: (tr: EditorState["tr"]) => {
			after = state.apply(tr).doc;
		},
	} as unknown as EditorView;
	return handlePaste(
		view,
		null as unknown as Parameters<typeof handlePaste>[1],
		content,
	)
		? after
		: null;
}

// The cells a copy of a block of cells gives: prosemirror-tables'
// CellSelection, from the cell holding `from` to the one holding `to`.
function copyCells(state: EditorState, from: string, to: string): Slice {
	return CellSelection.create(
		state.doc,
		cellAt(state.doc, from),
		cellAt(state.doc, to),
	).content();
}

describe("cellSlice", () => {
	it("leaves text as it is", () => {
		const pasted = slice([text("words")], 0, 0);
		expect(cellSlice(pasted, schema, true)).toBe(pasted);
		expect(read(insert(cursorAfterC(), pasted)).rows[1][0]).toBe("cwords");
	});

	it("leaves paragraphs as they are", () => {
		const pasted = slice([p(text("x")), p(text("y"))], 1, 1);
		expect(cellSlice(pasted, schema, true)).toBe(pasted);
	});

	it("makes a list and a heading paragraphs of the cell, and adds nothing for a divider", () => {
		const pasted = slice(
			[
				p(text("x")),
				bullets("li"),
				nodes.heading.create({ level: 2 }, text("h")),
				nodes.horizontalRule.create(),
				p(text("y")),
			],
			1,
			1,
		);
		const after = read(insert(cursorAfterC(), cellSlice(pasted, schema, true)));
		expect(after.top).toEqual(["table"]);
		expect(after.rows[1][0]).toBe("cx / li / h / y");
	});

	it("keeps text beside a list in the cell's paragraphs", () => {
		const pasted = slice([text("x"), bullets("li"), text("y")], 0, 0);
		const after = read(insert(cursorAfterC(), cellSlice(pasted, schema, true)));
		expect(after.top).toEqual(["table"]);
		expect(after.rows[1][0]).toBe("cx / li / y");
	});

	it("makes a table with a caption paragraphs of the cell", () => {
		const pasted = slice([p(text("caption")), table(row("t1", "t2"))], 1, 0);
		const after = read(insert(cursorAfterC(), cellSlice(pasted, schema, true)));
		expect(after.top).toEqual(["table"]);
		expect(after.rows[1][0]).toBe("ccaption / t1 / t2");
	});

	it("leaves a pasted block of cells for prosemirror-tables to fill the grid", () => {
		const state = cursorAfterC();
		const copied = copyCells(state, "a", "b");
		const after = tablePaste(state, cellSlice(copied, schema, true));
		expect(after && read(after).rows).toEqual([
			["a", "b"],
			["a", "b"],
		]);
	});

	it("leaves a pasted table for the grid, without the blank lines around it", () => {
		const state = cursorAfterC();
		const whole = copyCells(state, "a", "d").content.firstChild;
		expect(whole?.type).toBe(nodes.table);
		const pasted = slice(
			[p(), whole as Node, p(text("\u00a0")), p(nodes.hardBreak.create())],
			1,
			1,
		);
		const after = tablePaste(state, cellSlice(pasted, schema, true));
		expect(after && read(after).rows).toEqual([
			["a", "b"],
			["a", "b"],
			["c", "d"],
		]);
	});

	it("makes a dropped block of cells paragraphs of the cell", () => {
		const state = cursorAfterC();
		const dropped = cellSlice(copyCells(state, "a", "b"), schema, false);
		const after = read(drop(state, dropped));
		expect(after.top).toEqual(["table"]);
		expect(after.rows).toEqual([
			["a", "b"],
			["c / a / b", "d"],
		]);
	});

	it("makes a dropped whole table paragraphs of the cell", () => {
		const state = cursorAfterC();
		const dropped = cellSlice(
			slice([table(row("x", "y"))], 0, 0),
			schema,
			false,
		);
		const after = read(drop(state, dropped));
		expect(after.top).toEqual(["table"]);
		expect(after.rows).toEqual([
			["a", "b"],
			["c / x / y", "d"],
		]);
	});

	it("leaves a dropped whole list for ProseMirror to place", () => {
		const dropped = slice([bullets("li")], 0, 0);
		expect(cellSlice(dropped, schema, false)).toBe(dropped);
	});

	it("puts nothing in for a divider alone", () => {
		const pasted = slice([nodes.horizontalRule.create()], 0, 0);
		expect(cellSlice(pasted, schema, true).size).toBe(0);
	});
});

describe("dropsWhole", () => {
	it("takes a closed slice with no table", () => {
		expect(dropsWhole(slice([bullets("li")], 0, 0))).toBe(true);
		expect(dropsWhole(slice([nodes.horizontalRule.create()], 0, 0))).toBe(true);
	});

	it("refuses an open slice, and a slice holding a table", () => {
		expect(dropsWhole(slice([p(text("x")), bullets("li")], 1, 0))).toBe(false);
		expect(dropsWhole(slice([table(row("t"))], 0, 0))).toBe(false);
		expect(
			dropsWhole(slice([nodes.blockquote.create(null, table(row("t")))], 0, 0)),
		).toBe(false);
	});
});

describe("holdsLeafBlock", () => {
	it("finds a divider or an image", () => {
		expect(
			holdsLeafBlock(
				slice([p(text("x")), nodes.horizontalRule.create()], 1, 0),
			),
		).toBe(true);
		expect(
			holdsLeafBlock(
				slice(
					[p(text("x")), nodes.image.create({ src: "https://x/y.webp" })],
					1,
					0,
				),
			),
		).toBe(true);
	});

	it("finds nothing in text, lists and tables", () => {
		expect(
			holdsLeafBlock(
				slice(
					[
						p(text("x")),
						nodes.bulletList.create(
							null,
							nodes.listItem.create(null, p(text("li"))),
						),
						table(row("t1")),
					],
					1,
					0,
				),
			),
		).toBe(false);
	});
});
