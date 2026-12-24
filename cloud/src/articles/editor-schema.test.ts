import { getSchema } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import {
	ARTICLE_MARK_TYPES,
	ARTICLE_NODE_TYPES,
} from "../../../src/lib/articles/content";
import { articleSchemaExtensions } from "../../../src/lib/articles/editor-extensions";

// The editor and the validator agree on what an article may contain only because
// both read src/lib/articles/content.ts. This is the editor's half of that
// agreement: the schema Tiptap builds from the editor's extension list has
// exactly the shared node and mark names. Tiptap's schema builds in Node with
// no DOM, so this runs on the unit pool.
describe("the article editor's schema", () => {
	const schema = getSchema(articleSchemaExtensions);

	it("has exactly the shared node types", () => {
		expect(Object.keys(schema.nodes).sort()).toEqual(
			[...ARTICLE_NODE_TYPES].sort(),
		);
	});

	it("has exactly the shared mark types", () => {
		expect(Object.keys(schema.marks).sort()).toEqual(
			[...ARTICLE_MARK_TYPES].sort(),
		);
	});
});
