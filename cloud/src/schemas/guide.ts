// Valibot schemas for the guide endpoints (issue #401).
//
// The document schema is hand-written per node, keyed by the shared list in
// src/lib/guides/content.ts. NODE_SCHEMAS is a Record over that list, so a
// node added to the list without a schema here fails to compile.
//
// ProseMirror's own schema check accepts `javascript:` as a link href and as
// an image src, so attribute values have rules of their own here:
//
//   - a link href must parse as an http or https URL;
//   - an image src must be this guide's own image address on the app's image
//     host. The handler then checks that the image row exists
//     (cloud/src/guides/handlers.ts), which a schema cannot.
//
// v.object drops keys it does not name. Tiptap writes `target`, `rel` and
// `class` on a link, `alt` and `title` on an image, and `colwidth` and
// `align` on a table cell; none of them is kept, so none of them reaches the
// page. The stored document is the schema's output, not the request body.

import * as v from "valibot";

import {
	GUIDE_HEADING_LEVELS,
	GUIDE_IMAGE_MAX_DIMENSION,
	GUIDE_MAX_DEPTH,
	GUIDE_ORDERED_LIST_TYPES,
	GUIDE_TITLE_MAX,
	isGuideLinkHref,
	type GuideBlockNode,
	type GuideDoc,
	type GuideInlineNode,
	type GuideListItemNode,
	type GuideMark,
	type GuideNodeType,
	type GuideTableCellNode,
	type GuideTableRowNode,
} from "../../../src/lib/guides/content";
import { GUIDE_REPORT_REASONS } from "../../../src/lib/guides/report-reasons";
import { escapeRegExp } from "../../../src/lib/utils/regex";

const HrefSchema = v.pipe(
	v.string(),
	v.check(isGuideLinkHref, "Links must be http or https addresses"),
);

const MarkSchema: v.GenericSchema<unknown, GuideMark> = v.variant("type", [
	v.object({ type: v.literal("bold") }),
	v.object({ type: v.literal("italic") }),
	v.object({ type: v.literal("link"), attrs: v.object({ href: HrefSchema }) }),
]);

// Rounded rather than refused when fractional: the editor's resize handle
// commits whatever size the pointer reached.
const DimensionSchema = v.nullable(
	v.pipe(
		v.number(),
		v.minValue(1),
		v.maxValue(GUIDE_IMAGE_MAX_DIMENSION),
		v.transform(Math.round),
	),
);

// An image's `src`, given the address prefix this guide's images are served
// under (guideImageSrcPrefix in cloud/src/guides/storage.ts). The image id is
// the capture group, which validateDoc in cloud/src/guides/handlers.ts reads
// back out.
export function guideImageSrcPattern(prefix: string): RegExp {
	return new RegExp(`^${escapeRegExp(prefix)}([A-Za-z0-9_-]{21})\\.webp$`);
}

// One schema per allowed node. `doc` is built by guideDocSchema, which is the
// only caller of this record.
function nodeSchemas(imagePrefix: string) {
	const srcPattern = guideImageSrcPattern(imagePrefix);

	const text = v.object({
		type: v.literal("text"),
		text: v.pipe(v.string(), v.minLength(1)),
		marks: v.optional(v.pipe(v.array(MarkSchema), v.maxLength(3))),
	});
	const hardBreak = v.object({ type: v.literal("hardBreak") });
	const inline: v.GenericSchema<unknown, GuideInlineNode> = v.variant("type", [
		text,
		hardBreak,
	]);

	const block: v.GenericSchema<unknown, GuideBlockNode> = v.lazy(() =>
		v.variant("type", [
			schemas.paragraph,
			schemas.heading,
			schemas.bulletList,
			schemas.orderedList,
			schemas.blockquote,
			schemas.horizontalRule,
			schemas.image,
			schemas.table,
		]),
	);
	const blocks = v.pipe(v.array(block), v.minLength(1));

	// ProseMirror's list item content expression is "paragraph block*".
	const listItem: v.GenericSchema<unknown, GuideListItemNode> = v.object({
		type: v.literal("listItem"),
		content: v.pipe(
			blocks,
			v.check(
				(content) => content[0]?.type === "paragraph",
				"A list item starts with a paragraph",
			),
		),
	});
	const listItems = v.pipe(v.array(listItem), v.minLength(1));

	const paragraph = v.object({
		type: v.literal("paragraph"),
		content: v.optional(v.array(inline)),
	});

	// A cell is never merged: no button or key in the editor calls Tiptap's
	// mergeCells command, and the editor splits a pasted merge
	// (src/lib/guides/paste.ts). Tiptap writes both
	// spans on every cell; the stored cell keeps neither.
	const span = v.optional(v.literal(1, "Table cells can't be merged"));
	const tableCell: v.GenericSchema<unknown, GuideTableCellNode> = v.pipe(
		v.object({
			type: v.literal("tableCell"),
			attrs: v.optional(v.object({ colspan: span, rowspan: span })),
			content: v.pipe(v.array(paragraph), v.minLength(1)),
		}),
		v.transform(({ type, content }) => ({ type, content })),
	);
	const tableRow: v.GenericSchema<unknown, GuideTableRowNode> = v.object({
		type: v.literal("tableRow"),
		content: v.pipe(v.array(tableCell), v.minLength(1)),
	});

	const schemas = {
		doc: v.object({ type: v.literal("doc"), content: blocks }),
		text,
		hardBreak,
		paragraph,
		heading: v.object({
			type: v.literal("heading"),
			attrs: v.object({ level: v.picklist(GUIDE_HEADING_LEVELS) }),
			content: v.optional(v.array(inline)),
		}),
		bulletList: v.object({ type: v.literal("bulletList"), content: listItems }),
		orderedList: v.object({
			type: v.literal("orderedList"),
			attrs: v.optional(
				v.object({
					start: v.optional(
						v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(100_000)),
						1,
					),
					type: v.optional(
						v.nullable(v.picklist(GUIDE_ORDERED_LIST_TYPES)),
						null,
					),
				}),
				{ start: 1, type: null },
			),
			content: listItems,
		}),
		listItem,
		blockquote: v.object({ type: v.literal("blockquote"), content: blocks }),
		horizontalRule: v.object({ type: v.literal("horizontalRule") }),
		image: v.object({
			type: v.literal("image"),
			attrs: v.object({
				src: v.pipe(
					v.string(),
					v.regex(srcPattern, "Images must be uploaded to this guide"),
				),
				width: v.optional(DimensionSchema, null),
				height: v.optional(DimensionSchema, null),
			}),
		}),
		// Every row the same width, as the editor keeps it, so the first row
		// is a header over every column.
		table: v.object({
			type: v.literal("table"),
			content: v.pipe(
				v.array(tableRow),
				v.minLength(1),
				v.check(
					(rows) =>
						rows.every((row) => row.content.length === rows[0].content.length),
					"Every row of a table has the same number of cells",
				),
			),
		}),
		tableRow,
		tableCell,
	} satisfies Record<GuideNodeType, v.GenericSchema>;
	return schemas;
}

// The whole-document schema for one guide.
export function guideDocSchema(
	imagePrefix: string,
): v.GenericSchema<unknown, GuideDoc> {
	return nodeSchemas(imagePrefix).doc;
}

// Whether a value nests deeper than GUIDE_MAX_DEPTH. Run before the schema,
// because the schema and the renderer both recurse once per level. This walk
// stops descending at the limit, so its own depth is bounded.
export function exceedsGuideDepth(
	value: unknown,
	max = GUIDE_MAX_DEPTH,
): boolean {
	const walk = (node: unknown, depth: number): boolean => {
		if (depth > max) return true;
		if (node == null || typeof node !== "object") return false;
		const content = (node as { content?: unknown }).content;
		if (!Array.isArray(content)) return false;
		return content.some((child) => walk(child, depth + 1));
	};
	return walk(value, 0);
}

const GuideTitleSchema = v.pipe(
	v.string(),
	v.trim(),
	v.maxLength(
		GUIDE_TITLE_MAX,
		`A title is ${GUIDE_TITLE_MAX} characters or fewer`,
	),
);

// POST /v1/guides — a new draft. The title may be empty; a guide needs one to
// be published, not to be saved.
export const CreateGuideSchema = v.object({
	title: v.optional(GuideTitleSchema, ""),
});

// PATCH /v1/guides/:id — an autosave of the working copy. `doc` is validated
// separately by guideDocSchema, because its image rule depends on the guide.
// `rev` is the working revision the edit was made from.
export const SaveGuideSchema = v.object({
	title: GuideTitleSchema,
	doc: v.unknown(),
	rev: v.pipe(v.number(), v.integer(), v.minValue(0)),
});

// POST /v1/guides/:id/publish. `rev` names the working revision the author is
// looking at, so a stale tab cannot publish text it never showed.
export const PublishGuideSchema = v.object({
	rev: v.pipe(v.number(), v.integer(), v.minValue(0)),
});

export const ReportGuideSchema = v.object({
	reason: v.picklist(GUIDE_REPORT_REASONS),
});

//   takedown         close the row: images deleted and purged, the star and
//                    open reports cleared. Not reversible.
//   star/unstar      the home panel's curation.
//   resolve_reports  the reports were read and the guide stays up.
export const GUIDE_MODERATION_ACTIONS = [
	"takedown",
	"star",
	"unstar",
	"resolve_reports",
] as const;

export type GuideModerationAction = (typeof GUIDE_MODERATION_ACTIONS)[number];

export const ModerateGuideSchema = v.object({
	action: v.picklist(GUIDE_MODERATION_ACTIONS),
});
