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
import { GUIDE_HEADING_LEVELS, isGuideLinkHref } from "./content";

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
];
