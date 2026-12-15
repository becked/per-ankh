// The Tiptap extensions that define a guide document's schema (issue #401).
//
// The node and mark names these produce must equal GUIDE_NODE_TYPES and
// GUIDE_MARK_TYPES in ./content.ts, which the Worker's validator is keyed by.
// cloud/src/guides/editor-schema.test.ts builds the schema from this list in
// Node and compares names, so turning on a StarterKit member here without
// adding it to the shared list, and to the validator, fails that test.
//
// Behaviour-only members (undo, drop and gap cursors, the list keymap, the
// trailing paragraph) add no node or mark and stay on. The editor adds the
// file handler, which also adds none.

import { StarterKit } from "@tiptap/starter-kit";
import { Image } from "@tiptap/extension-image";
import { Table, TableCell, TableRow } from "@tiptap/extension-table";
import { GUIDE_HEADING_LEVELS, isGuideLinkHref } from "./content";

// A cell as content.ts describes it: paragraphs, one row and one column.
// Tiptap's cell holds any block, and reads a column width and an alignment
// from pasted HTML. A guide has no control for either and the save drops
// both, so a pasted one would show only until the next reload: neither is
// read. Merged cells are split before a paste is parsed
// (flattenPastedTables in ./paste.ts), and no command here merges them.
//
// There is no header cell node, since the first row is the header. A pasted
// <th> is read as a cell, by the same rules as a <td>.
const GuideTableCell = TableCell.extend({
	content: "paragraph+",
	parseHTML() {
		const rules = this.parent?.() ?? [];
		return [...rules, ...rules.map((rule) => ({ ...rule, tag: "th" }))];
	},
	addAttributes() {
		return {
			...this.parent?.(),
			colwidth: { default: null, parseHTML: () => null },
			align: { default: null, parseHTML: () => null },
		};
	},
});

// Tiptap's row also takes the header cell this schema leaves out.
const GuideTableRow = TableRow.extend({ content: "tableCell*" });

export const guideSchemaExtensions = [
	StarterKit.configure({
		code: false,
		codeBlock: false,
		strike: false,
		underline: false,
		heading: { levels: [...GUIDE_HEADING_LEVELS] },
		link: {
			openOnClick: false,
			autolink: true,
			defaultProtocol: "https",
			// The validator's rule, so the editor never makes a link a save
			// would refuse: mailto:, tel: and the rest are not created.
			isAllowedUri: (url) => isGuideLinkHref(url),
		},
	}),
	// Block-level, and never a data: URL: every image is uploaded first and
	// inserted with the address the Worker returned.
	Image.configure({
		inline: false,
		allowBase64: false,
		resize: {
			enabled: true,
			directions: ["top-left", "top-right", "bottom-left", "bottom-right"],
			alwaysPreserveAspectRatio: true,
			minWidth: 64,
			minHeight: 64,
		},
	}),
	// Not resizable: a column takes the width its text needs, and a table
	// wider than the page scrolls sideways.
	Table,
	GuideTableRow,
	GuideTableCell,
];
