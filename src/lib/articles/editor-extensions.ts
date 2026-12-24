// The Tiptap extensions that define an article document's schema (issue #401).
//
// The node and mark names these produce must equal ARTICLE_NODE_TYPES and
// ARTICLE_MARK_TYPES in ./content.ts, which the Worker's validator is keyed by.
// cloud/src/articles/editor-schema.test.ts builds the schema from this list in
// Node and compares names, so turning on a StarterKit member here without
// adding it to the shared list, and to the validator, fails that test.
//
// Behaviour-only members (undo, drop and gap cursors, the list keymap, the
// trailing paragraph) add no node or mark and stay on. The editor adds the
// file handler, which also adds none.

import { InputRule } from "@tiptap/core";
import { findTable } from "@tiptap/pm/tables";
import { StarterKit } from "@tiptap/starter-kit";
import { HorizontalRule } from "@tiptap/extension-horizontal-rule";
import { Image } from "@tiptap/extension-image";
import { Table, TableCell, TableRow } from "@tiptap/extension-table";
import { ARTICLE_HEADING_LEVELS, isArticleLinkHref } from "./content";

// Typing --- in a cell would add a divider there and split the table in
// two. A cell holds text only. In a cell this rule does nothing, so the text
// stays as typed.
const ArticleHorizontalRule = HorizontalRule.extend({
	addInputRules() {
		return (this.parent?.() ?? []).map(
			(rule) =>
				new InputRule({
					find: rule.find,
					undoable: rule.undoable,
					handler: (props) =>
						findTable(props.state.doc.resolve(props.range.from))
							? null
							: rule.handler(props),
				}),
		);
	},
});

// A cell as content.ts describes it: paragraphs, one row and one column.
// Tiptap's cell holds any block, and reads a column width and an alignment
// from pasted HTML. An article has no control for either and the save drops
// both, so a pasted one would show only until the next reload: neither is
// read. Merged cells are split before a paste is parsed
// (flattenPastedTables in ./paste.ts). Tiptap's table extension adds a
// mergeCells command, but no button or key here calls it.
//
// There is no header cell node, since the first row is the header. A pasted
// <th> is read as a cell, by the same rules as a <td>.
const ArticleTableCell = TableCell.extend({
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
const ArticleTableRow = TableRow.extend({ content: "tableCell*" });

export const articleSchemaExtensions = [
	StarterKit.configure({
		code: false,
		codeBlock: false,
		strike: false,
		underline: false,
		horizontalRule: false,
		heading: { levels: [...ARTICLE_HEADING_LEVELS] },
		link: {
			openOnClick: false,
			autolink: true,
			defaultProtocol: "https",
			// The validator's rule, so the editor never makes a link a save
			// would refuse: mailto:, tel: and the rest are not created.
			isAllowedUri: (url) => isArticleLinkHref(url),
		},
	}),
	ArticleHorizontalRule,
	// Block-level, and never a data: URL: every image is uploaded first and
	// inserted with the address the Worker returned. So there is no typed
	// ![alt](address) shortcut, which would make an image from an address
	// the save refuses.
	Image.extend({ addInputRules: () => [] }).configure({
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
	ArticleTableRow,
	ArticleTableCell,
];
