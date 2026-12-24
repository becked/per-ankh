// What a paste or a drop into a table cell puts there, once ProseMirror has
// read it. The editor calls cellSlice from transformPasted, for a paste and
// for a drop. It has no DOM code, so the Worker's unit tests run it.

import {
	Fragment,
	Slice,
	type Node as PMNode,
	type Schema,
} from "@tiptap/pm/model";

// 1 when the slice's first or last textblock is open, so that it joins the
// paragraph at the cursor, as a paste of plain text does. Otherwise 0. Text
// at the slice's top level always joins it.
function textblockOpen(
	edge: PMNode | null,
	open: number,
	side: "first" | "last",
): number {
	if (edge?.isInline) return 1;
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

// Whether the content holds a table, at any depth.
export function holdsTable(content: Fragment): boolean {
	let found = false;
	content.descendants((node) => {
		if (node.type.name === "table") found = true;
		return !found;
	});
	return found;
}

// Whether a dropped slice goes in whole, where ProseMirror fits it: a closed
// slice with no table in it. It can't split the table, since ProseMirror puts
// it in the cell when it fits and beside the table when it doesn't. A table
// dropped on a cell would land beside the table, so a slice holding one
// becomes its text instead.
export function dropsWhole(slice: Slice): boolean {
	return (
		slice.openStart === 0 && slice.openEnd === 0 && !holdsTable(slice.content)
	);
}

// What a paste or a drop into a cell puts there. A cell holds text only, and
// anything else splits the table in two.
//
// Text and paragraphs stay as they are, and so does a drop that goes in whole
// (dropsWhole).
//
// A pasted table and nothing else stays as it is too: prosemirror-tables
// pastes its cells into the grid from the cursor. So do the rows that copying
// a block of cells gives. Blank paragraphs around them don't count, so a
// table copied from an article with the line above or below it still fills the
// grid. prosemirror-tables fills the grid for a paste only, so on a drop
// (`paste` false) a table or rows become their text.
//
// Anything else becomes its text. Each paragraph, heading and cell in it
// becomes a paragraph of the cell. A divider or an image has no text, so
// nothing goes in for it.
export function cellSlice(slice: Slice, schema: Schema, paste: boolean): Slice {
	const { paragraph } = schema.nodes;
	const nodes: PMNode[] = [];
	slice.content.forEach((node) => nodes.push(node));
	if (
		nodes.every((node) => node.isInline || node.type === paragraph) ||
		(!paste && dropsWhole(slice))
	) {
		return slice;
	}

	const blank = (node: PMNode) =>
		node.type === paragraph && node.textContent.trim() === "";
	let first = 0;
	let end = nodes.length;
	while (first < end && blank(nodes[first])) first++;
	while (end > first && blank(nodes[end - 1])) end--;
	const grid = nodes.slice(first, end);
	if (
		paste &&
		((grid.length === 1 && grid[0].type.name === "table") ||
			(grid.length > 0 && grid.every((node) => node.type.name === "tableRow")))
	) {
		return new Slice(
			Fragment.from(grid),
			first === 0 ? slice.openStart : 0,
			end === nodes.length ? slice.openEnd : 0,
		);
	}

	const lines: PMNode[] = [];
	let text: PMNode[] = [];
	const endText = () => {
		if (text.length > 0) lines.push(paragraph.create(null, text));
		text = [];
	};
	const addTextblocks = (node: PMNode) => {
		if (node.isInline) {
			text.push(node);
			return false;
		}
		endText();
		if (!node.isTextblock) return true;
		lines.push(
			node.type === paragraph ? node : paragraph.create(null, node.content),
		);
		return false;
	};
	slice.content.forEach((node) => {
		if (addTextblocks(node)) node.descendants(addTextblocks);
	});
	endText();
	if (lines.length === 0) return Slice.empty;
	return new Slice(
		Fragment.from(lines),
		textblockOpen(slice.content.firstChild, slice.openStart, "first"),
		textblockOpen(slice.content.lastChild, slice.openEnd, "last"),
	);
}
