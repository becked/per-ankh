import { getSchema } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import {
	GUIDE_MARK_TYPES,
	GUIDE_NODE_TYPES,
} from "../../../src/lib/guides/content";
import { guideSchemaExtensions } from "../../../src/lib/guides/editor-extensions";

// The editor and the validator agree on what a guide may contain only because
// both read src/lib/guides/content.ts. This is the editor's half of that
// agreement: the schema Tiptap builds from the editor's extension list has
// exactly the shared node and mark names. Tiptap's schema builds in Node with
// no DOM, so this runs on the unit pool.
describe("the guide editor's schema", () => {
	const schema = getSchema(guideSchemaExtensions);

	it("has exactly the shared node types", () => {
		expect(Object.keys(schema.nodes).sort()).toEqual(
			[...GUIDE_NODE_TYPES].sort(),
		);
	});

	it("has exactly the shared mark types", () => {
		expect(Object.keys(schema.marks).sort()).toEqual(
			[...GUIDE_MARK_TYPES].sort(),
		);
	});
});
