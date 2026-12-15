// The guide endpoints end to end (issue #401): drafts, autosave validation,
// the publish gate, the public reads, image uploads, delete and the sweep.
//
// Clef is stubbed (helpers.ts). The thresholds themselves are the eval's
// output; what is pinned here is the request the gate sends, what each outcome
// does to the two document slots, and which gates refuse before any inference
// is spent.

import { applyD1Migrations, env, SELF } from "cloudflare:test";
import { strFromU8, unzipSync } from "fflate";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
	expectErrorCode,
	expectOk,
	expectStatus,
} from "../../helpers/assertions";
import { aiUsageRows, withAiSpend } from "../../helpers/ai-usage";
import { withVar } from "../../helpers/vars";
import { makeUser, type TestUser } from "../../helpers/builders";
import { request } from "../../helpers/requests";
import { tooSmallScreenshotBytes } from "../../helpers/screenshot-image";
import {
	author,
	createGuide,
	installClefStub,
	paragraphDoc,
	publishedGuide,
	publishGuide,
	saveGuide,
	uploadGuideImage,
	writtenGuide,
	type ClefStub,
	type OwnerGuide,
} from "./helpers";
import { CONTEXT, QUESTIONS } from "../../../src/guides/clef";
import { sweepGuideImages } from "../../../src/guides/sweep";
import {
	GUIDE_DRAFTS_MAX,
	GUIDE_TEXT_MAX,
} from "../../../../src/lib/guides/content";
import {
	guideImageKey,
	guideImagePrefix,
} from "../../../../src/lib/guides/public-urls";

beforeAll(async () => {
	await applyD1Migrations(env.SHARE_DB, env.TEST_MIGRATIONS);
});

let clef: ClefStub;
beforeEach(() => {
	clef = installClefStub();
});

function imageSrc(guideId: string, imageId: string): string {
	return `${env.SCREENSHOT_BASE_URL}/${guideImagePrefix(guideId)}${imageId}.webp`;
}

interface UploadedImage {
	image: { image_id: string; url: string; width: number; height: number };
}

// ---------- Drafts ----------

describe("POST /v1/guides", () => {
	it("creates a draft with an empty working copy", async () => {
		const user = await makeUser();
		const guide = await createGuide(user, "  My guide  ");
		expect(guide.title).toBe("My guide");
		expect(guide.slug).toBeNull();
		expect(guide.published).toBeNull();
		expect(guide.has_unpublished_changes).toBe(true);
		expect(guide.doc).toEqual({
			type: "doc",
			content: [{ type: "paragraph" }],
		});
	});

	it("refuses a draft past the unpublished-drafts cap", async () => {
		const user = await makeUser();
		for (let i = 0; i < GUIDE_DRAFTS_MAX; i++) await createGuide(user);
		await expectErrorCode(
			await request.post({ path: "/v1/guides", as: user, body: {} }),
			{ status: 409, code: "GUIDE_DRAFT_LIMIT" },
		);
	});

	it("requires a session", async () => {
		await expectErrorCode(
			await request.post({ path: "/v1/guides", body: {} }),
			{
				status: 401,
				code: "UNAUTHORIZED",
			},
		);
	});
});

describe("GET /v1/guides/:id", () => {
	it("is the author's alone", async () => {
		const user = await makeUser();
		const other = await makeUser();
		const guide = await createGuide(user);
		await expectOk(
			await request.get({ path: `/v1/guides/${guide.guide_id}`, as: user }),
		);
		await expectErrorCode(
			await request.get({ path: `/v1/guides/${guide.guide_id}`, as: other }),
			{ status: 404, code: "NOT_FOUND" },
		);
	});
});

// ---------- Autosave ----------

describe("PATCH /v1/guides/:id", () => {
	it("stores the schema's output, dropping attributes it does not name", async () => {
		const user = await makeUser();
		const guide = await createGuide(user);
		const doc = {
			type: "doc",
			content: [
				{
					type: "paragraph",
					content: [
						{
							type: "text",
							text: "the wiki",
							marks: [
								{
									type: "link",
									attrs: {
										href: "https://example.org/page",
										target: "_blank",
										rel: "noopener",
										class: "evil",
									},
								},
							],
						},
					],
				},
				{
					type: "heading",
					attrs: { level: 2 },
					content: [{ type: "text", text: "Opening" }],
				},
				{
					type: "orderedList",
					content: [
						{
							type: "listItem",
							content: [
								{
									type: "paragraph",
									content: [{ type: "text", text: "Scout" }],
								},
							],
						},
					],
				},
			],
		};
		const saved = await expectOk<{ rev: number }>(
			await saveGuide(user, guide.guide_id, {
				title: "T",
				doc,
				rev: guide.rev,
			}),
		);
		expect(saved.rev).toBe(guide.rev + 1);

		const { guide: loaded } = await expectOk<{ guide: OwnerGuide }>(
			await request.get({ path: `/v1/guides/${guide.guide_id}`, as: user }),
		);
		expect(loaded.doc).toEqual({
			type: "doc",
			content: [
				{
					type: "paragraph",
					content: [
						{
							type: "text",
							text: "the wiki",
							marks: [
								{ type: "link", attrs: { href: "https://example.org/page" } },
							],
						},
					],
				},
				{
					type: "heading",
					attrs: { level: 2 },
					content: [{ type: "text", text: "Opening" }],
				},
				{
					type: "orderedList",
					attrs: { start: 1, type: null },
					content: [
						{
							type: "listItem",
							content: [
								{
									type: "paragraph",
									content: [{ type: "text", text: "Scout" }],
								},
							],
						},
					],
				},
			],
		});
	});

	it("stores a table's cells without their spans, width or alignment", async () => {
		const user = await makeUser();
		const guide = await createGuide(user);
		// A table as Tiptap's getJSON writes it: every cell carries all four.
		const cell = (text: string) => ({
			type: "tableCell",
			attrs: { colspan: 1, rowspan: 1, colwidth: null, align: null },
			content: [{ type: "paragraph", content: [{ type: "text", text }] }],
		});
		const doc = {
			type: "doc",
			content: [
				{
					type: "table",
					content: [
						{ type: "tableRow", content: [cell("Unit"), cell("Cost")] },
						{ type: "tableRow", content: [cell("Warrior"), cell("30")] },
					],
				},
			],
		};
		await expectOk(
			await saveGuide(user, guide.guide_id, {
				title: "T",
				doc,
				rev: guide.rev,
			}),
		);

		const { guide: loaded } = await expectOk<{ guide: OwnerGuide }>(
			await request.get({ path: `/v1/guides/${guide.guide_id}`, as: user }),
		);
		const stored = (text: string) => ({
			type: "tableCell",
			content: [{ type: "paragraph", content: [{ type: "text", text }] }],
		});
		expect(loaded.doc).toEqual({
			type: "doc",
			content: [
				{
					type: "table",
					content: [
						{ type: "tableRow", content: [stored("Unit"), stored("Cost")] },
						{ type: "tableRow", content: [stored("Warrior"), stored("30")] },
					],
				},
			],
		});
	});

	const paragraphCell = {
		type: "tableCell",
		content: [{ type: "paragraph", content: [{ type: "text", text: "x" }] }],
	};

	it.each([
		[
			"a merged table cell",
			{
				type: "doc",
				content: [
					{
						type: "table",
						content: [
							{
								type: "tableRow",
								content: [
									{ ...paragraphCell, attrs: { colspan: 2, rowspan: 1 } },
								],
							},
						],
					},
				],
			},
		],
		[
			"a table whose rows differ in width",
			{
				type: "doc",
				content: [
					{
						type: "table",
						content: [
							{ type: "tableRow", content: [paragraphCell, paragraphCell] },
							{ type: "tableRow", content: [paragraphCell] },
						],
					},
				],
			},
		],
		[
			"a list in a table cell",
			{
				type: "doc",
				content: [
					{
						type: "table",
						content: [
							{
								type: "tableRow",
								content: [
									{
										type: "tableCell",
										content: [
											{
												type: "bulletList",
												content: [
													{
														type: "listItem",
														content: paragraphCell.content,
													},
												],
											},
										],
									},
								],
							},
						],
					},
				],
			},
		],
		[
			"a javascript: link",
			{
				type: "doc",
				content: [
					{
						type: "paragraph",
						content: [
							{
								type: "text",
								text: "x",
								marks: [
									{ type: "link", attrs: { href: "javascript:alert(1)" } },
								],
							},
						],
					},
				],
			},
		],
		["an unknown node", { type: "doc", content: [{ type: "codeBlock" }] }],
		[
			"an unknown mark",
			{
				type: "doc",
				content: [
					{
						type: "paragraph",
						content: [{ type: "text", text: "x", marks: [{ type: "strike" }] }],
					},
				],
			},
		],
		[
			"an h1",
			{
				type: "doc",
				content: [
					{
						type: "heading",
						attrs: { level: 1 },
						content: [{ type: "text", text: "x" }],
					},
				],
			},
		],
		[
			"an image from another host",
			{
				type: "doc",
				content: [
					{ type: "image", attrs: { src: "https://evil.example/x.webp" } },
				],
			},
		],
		[
			"a list item that does not start with a paragraph",
			{
				type: "doc",
				content: [
					{
						type: "bulletList",
						content: [
							{ type: "listItem", content: [{ type: "horizontalRule" }] },
						],
					},
				],
			},
		],
	])("refuses %s", async (_label, doc) => {
		const user = await makeUser();
		const guide = await createGuide(user);
		await expectErrorCode(
			await saveGuide(user, guide.guide_id, {
				title: "T",
				doc,
				rev: guide.rev,
			}),
			{ status: 400, code: "INVALID_GUIDE" },
		);
	});

	it("refuses nesting past the depth limit", async () => {
		const user = await makeUser();
		const guide = await createGuide(user);
		let node: unknown = {
			type: "paragraph",
			content: [{ type: "text", text: "deep" }],
		};
		for (let i = 0; i < 40; i++) node = { type: "blockquote", content: [node] };
		await expectErrorCode(
			await saveGuide(user, guide.guide_id, {
				title: "T",
				doc: { type: "doc", content: [node] },
				rev: guide.rev,
			}),
			{ status: 400, code: "INVALID_GUIDE" },
		);
	});

	it("refuses text over the cap", async () => {
		const user = await makeUser();
		const guide = await createGuide(user);
		await expectErrorCode(
			await saveGuide(user, guide.guide_id, {
				title: "T",
				doc: paragraphDoc("x".repeat(GUIDE_TEXT_MAX + 1)),
				rev: guide.rev,
			}),
			{ status: 400, code: "GUIDE_TOO_LONG" },
		);
	});

	it("refuses a body over the cap that declares no Content-Length", async () => {
		const user = await makeUser();
		const guide = await createGuide(user);
		const bytes = new TextEncoder().encode(
			JSON.stringify({
				title: "T",
				doc: paragraphDoc("x".repeat(1024 * 1024)),
				rev: guide.rev,
			}),
		);
		// A stream body goes out chunked, with no Content-Length to check.
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(bytes);
				controller.close();
			},
		});
		const req = new Request(`http://test/v1/guides/${guide.guide_id}`, {
			method: "PATCH",
			headers: {
				Origin: "http://localhost:1420",
				Cookie: `session=${user.sessionToken}`,
				"Content-Type": "application/json",
			},
			body,
		});
		expect(req.headers.get("Content-Length")).toBeNull();
		await expectErrorCode(await SELF.fetch(req), {
			status: 413,
			code: "BODY_TOO_LARGE",
		});
	});

	it("refuses a save made from a stale revision", async () => {
		const user = await makeUser();
		const guide = await createGuide(user);
		await expectOk(
			await saveGuide(user, guide.guide_id, {
				title: "A",
				doc: paragraphDoc("a"),
				rev: guide.rev,
			}),
		);
		await expectErrorCode(
			await saveGuide(user, guide.guide_id, {
				title: "B",
				doc: paragraphDoc("b"),
				rev: guide.rev,
			}),
			{ status: 409, code: "STALE_DRAFT" },
		);
	});

	it("is not classified", async () => {
		const user = await makeUser();
		await writtenGuide(user);
		expect(clef.calls).toHaveLength(0);
	});

	it("404s another user's guide", async () => {
		const user = await makeUser();
		const other = await makeUser();
		const guide = await createGuide(user);
		await expectErrorCode(
			await saveGuide(other, guide.guide_id, {
				title: "T",
				doc: paragraphDoc("x"),
				rev: guide.rev,
			}),
			{ status: 404, code: "NOT_FOUND" },
		);
	});
});

// ---------- Images ----------

describe("POST /v1/guides/:id/images", () => {
	it("stores an accepted image that a save can then reference", async () => {
		const user = await author();
		const guide = await createGuide(user, "Pics");
		const { image } = await expectOk<UploadedImage>(
			await uploadGuideImage(user, guide.guide_id),
		);
		expect(image.url).toBe(imageSrc(guide.guide_id, image.image_id));
		const stored = await env.SCREENSHOT_BUCKET.get(
			`${guideImagePrefix(guide.guide_id)}${image.image_id}.webp`,
		);
		expect(stored).not.toBeNull();

		await expectOk(
			await saveGuide(user, guide.guide_id, {
				title: "Pics",
				doc: {
					type: "doc",
					content: [
						{
							type: "image",
							attrs: {
								src: image.url,
								alt: "dropped",
								width: 320,
								height: 240,
							},
						},
					],
				},
				rev: guide.rev,
			}),
		);
		const { guide: loaded } = await expectOk<{ guide: OwnerGuide }>(
			await request.get({ path: `/v1/guides/${guide.guide_id}`, as: user }),
		);
		expect(loaded.doc.content[0]).toEqual({
			type: "image",
			attrs: { src: image.url, width: 320, height: 240 },
		});
	});

	it("stores an image under the screenshot upload's long-edge floor", async () => {
		const user = await author();
		const guide = await createGuide(user);
		const { image } = await expectOk<UploadedImage>(
			await uploadGuideImage(user, guide.guide_id, tooSmallScreenshotBytes()),
		);
		expect(image).toMatchObject({ width: 320, height: 240 });
		expect(clef.calls).toHaveLength(1);
	});

	it("refuses an image src naming no image of this guide", async () => {
		const user = await makeUser();
		const guide = await createGuide(user);
		await expectErrorCode(
			await saveGuide(user, guide.guide_id, {
				title: "T",
				doc: {
					type: "doc",
					content: [
						{
							type: "image",
							attrs: { src: imageSrc(guide.guide_id, "a".repeat(21)) },
						},
					],
				},
				rev: guide.rev,
			}),
			{ status: 400, code: "UNKNOWN_IMAGE" },
		);
	});

	it("refuses an image in the classifier's review band rather than queueing it", async () => {
		const user = await author();
		const guide = await createGuide(user);
		clef.image = { ...clef.image, contains_nsfw: 0.5 };
		await expectErrorCode(await uploadGuideImage(user, guide.guide_id), {
			status: 422,
			code: "GUIDE_IMAGE_REJECTED",
		});
		const rows = await env.SHARE_DB.prepare(
			"SELECT COUNT(*) AS n FROM guide_images WHERE guide_id = ?",
		)
			.bind(guide.guide_id)
			.first<{ n: number }>();
		expect(rows?.n).toBe(0);
	});

	it("refuses without accepted terms, before spending a Clef call", async () => {
		const user = await makeUser();
		const guide = await createGuide(user);
		await expectErrorCode(await uploadGuideImage(user, guide.guide_id), {
			status: 403,
			code: "TERMS_NOT_ACCEPTED",
		});
		expect(clef.calls).toHaveLength(0);
	});

	it("writes the call to the AI ledger as a guide image", async () => {
		const user = await author();
		const guide = await createGuide(user);
		await expectOk(await uploadGuideImage(user, guide.guide_id));
		// 1,742 is the usage the stubbed image answer reports.
		expect(await aiUsageRows(user.userId)).toEqual([
			{
				feature: "guide_image",
				ip_address: null,
				input_tokens: 1742,
				cached_input_tokens: 0,
				output_tokens: 0,
			},
		]);
	});

	it("refuses once the classifier's daily ceiling is spent, before the classifier", async () => {
		const user = await author();
		const guide = await createGuide(user);
		// 5M Clef input tokens at $0.24/M: $1.20 against the 50-cent default.
		await withAiSpend("screenshot", "start of day", 5_000_000, async () => {
			const res = await uploadGuideImage(user, guide.guide_id);
			expect(res.status).toBe(429);
			const body = await res.json<{ error: string; code: string }>();
			expect(body.code).toBe("RATE_LIMIT_CLASSIFIER_DAILY");
			// The message names a guide image, not a screenshot.
			expect(body.error).toMatch(/^Image screening/);
		});
		expect(clef.calls).toHaveLength(0);
	});
});

// ---------- Publish ----------

describe("POST /v1/guides/:id/publish", () => {
	it("sends the flattened guide in the state, beside the context", async () => {
		const user = await author();
		const { guide, rev } = await writtenGuide(
			user,
			"Opening",
			"Settle on the river.",
		);
		await expectOk(await publishGuide(user, guide.guide_id, rev));
		expect(clef.calls).toHaveLength(1);
		expect(clef.calls[0].body).toEqual({
			model: "clef",
			state: { context: CONTEXT, guide: "Opening\n\nSettle on the river." },
			questions: QUESTIONS,
		});
	});

	it("publishes the working copy and fixes the slug at first publish", async () => {
		const user = await author();
		const published = await publishedGuide(user, "Rome: The Opening!");
		expect(published.slug).toBe("rome-the-opening");
		expect(published.published?.title).toBe("Rome: The Opening!");
		expect(published.has_unpublished_changes).toBe(false);

		// A title edit and a republish keep the slug.
		const { rev } = await expectOk<{ rev: number }>(
			await saveGuide(user, published.guide_id, {
				title: "Rome, revisited",
				doc: paragraphDoc("New text."),
				rev: published.rev,
			}),
		);
		const { guide: again } = await expectOk<{ guide: OwnerGuide }>(
			await publishGuide(user, published.guide_id, rev),
		);
		expect(again.slug).toBe("rome-the-opening");
		expect(again.published?.title).toBe("Rome, revisited");
	});

	it("gives a colliding title a numbered slug", async () => {
		const a = await author();
		const b = await author();
		const first = await publishedGuide(a, "Same Title");
		const second = await publishedGuide(b, "Same Title");
		expect(first.slug).toBe("same-title");
		expect(second.slug).toBe("same-title-2");
	});

	it("does not let a slug shadow a guides route", async () => {
		const user = await author();
		const published = await publishedGuide(user, "Mine");
		expect(published.slug).toBe("mine-guide");
	});

	it("refuses a failing guide and names the question", async () => {
		const user = await author();
		const { guide, rev } = await writtenGuide(user);
		clef.text = { ...clef.text, contains_profanity: 0.9 };
		const res = await publishGuide(user, guide.guide_id, rev);
		expect(res.status).toBe(422);
		const body = (await res.json()) as {
			code: string;
			questions: string[];
			error: string;
		};
		expect(body.code).toBe("GUIDE_REJECTED");
		expect(body.questions).toEqual(["contains_profanity"]);
		expect(body.error).toContain("strong profanity");

		const { guide: loaded } = await expectOk<{ guide: OwnerGuide }>(
			await request.get({ path: `/v1/guides/${guide.guide_id}`, as: user }),
		);
		expect(loaded.published).toBeNull();
		expect(loaded.slug).toBeNull();
	});

	it("leaves the published version live when a publish of changes is refused", async () => {
		const user = await author();
		const published = await publishedGuide(user, "Live guide");
		const { rev } = await expectOk<{ rev: number }>(
			await saveGuide(user, published.guide_id, {
				title: "Live guide",
				doc: paragraphDoc("Something refused."),
				rev: published.rev,
			}),
		);
		clef.text = { ...clef.text, is_advertising: 0.95 };
		await expectErrorCode(await publishGuide(user, published.guide_id, rev), {
			status: 422,
			code: "GUIDE_REJECTED",
		});

		const { guide: live } = await expectOk<{ guide: { doc: unknown } }>(
			await request.get({ path: `/v1/guides/by-slug/${published.slug}` }),
		);
		expect(live.doc).toEqual(paragraphDoc("Settle on the river."));
		const { guide: own } = await expectOk<{ guide: OwnerGuide }>(
			await request.get({ path: `/v1/guides/${published.guide_id}`, as: user }),
		);
		expect(own.doc).toEqual(paragraphDoc("Something refused."));
		expect(own.has_unpublished_changes).toBe(true);
	});

	it("refuses when the classifier is unavailable, and changes nothing", async () => {
		const user = await author();
		const { guide, rev } = await writtenGuide(user);
		clef.fail = true;
		await expectErrorCode(await publishGuide(user, guide.guide_id, rev), {
			status: 503,
			code: "CLASSIFIER_UNAVAILABLE",
		});
		const { guide: loaded } = await expectOk<{ guide: OwnerGuide }>(
			await request.get({ path: `/v1/guides/${guide.guide_id}`, as: user }),
		);
		expect(loaded.published).toBeNull();
	});

	it("writes the call to the AI ledger at the tokens the reply reported", async () => {
		const user = await author();
		const { guide, rev } = await writtenGuide(user);
		await expectOk(await publishGuide(user, guide.guide_id, rev));
		// 812 is the usage the stubbed text answer reports.
		expect(await aiUsageRows(user.userId)).toEqual([
			{
				feature: "guide_text",
				ip_address: null,
				input_tokens: 812,
				cached_input_tokens: 0,
				output_tokens: 0,
			},
		]);
	});

	it("refuses once the month's AI budget is spent, and changes nothing", async () => {
		const user = await author();
		const { guide, rev } = await writtenGuide(user);
		// One pool for every feature. 4M ask input tokens at $0.30/M: $1.20
		// against a $1 budget.
		await withAiSpend("ask", "start of month", 4_000_000, async () => {
			await withVar("AI_MONTHLY_BUDGET_USD", "1", async () => {
				await expectErrorCode(await publishGuide(user, guide.guide_id, rev), {
					status: 429,
					code: "RATE_LIMIT_AI_BUDGET",
				});
			});
		});
		expect(clef.calls).toHaveLength(0);
		const { guide: loaded } = await expectOk<{ guide: OwnerGuide }>(
			await request.get({ path: `/v1/guides/${guide.guide_id}`, as: user }),
		);
		expect(loaded.published).toBeNull();
	});

	it("refuses once the classifier's daily ceiling is spent", async () => {
		const user = await author();
		const { guide, rev } = await writtenGuide(user);
		// 5M Clef input tokens at $0.24/M: $1.20 against the 50-cent default.
		await withAiSpend("guide_image", "start of day", 5_000_000, async () => {
			await expectErrorCode(await publishGuide(user, guide.guide_id, rev), {
				status: 429,
				code: "RATE_LIMIT_CLASSIFIER_DAILY",
			});
		});
		expect(clef.calls).toHaveLength(0);
	});

	it("refuses before the classifier without terms, a title, text or the current revision", async () => {
		const noTerms = await makeUser();
		const draft = await writtenGuide(noTerms);
		await expectErrorCode(
			await publishGuide(noTerms, draft.guide.guide_id, draft.rev),
			{
				status: 403,
				code: "TERMS_NOT_ACCEPTED",
			},
		);

		const user = await author();
		const untitled = await writtenGuide(user, "");
		await expectErrorCode(
			await publishGuide(user, untitled.guide.guide_id, untitled.rev),
			{
				status: 400,
				code: "TITLE_REQUIRED",
			},
		);

		const empty = await createGuide(user, "Empty");
		await expectErrorCode(await publishGuide(user, empty.guide_id, empty.rev), {
			status: 400,
			code: "EMPTY_GUIDE",
		});

		const stale = await writtenGuide(user);
		await expectErrorCode(
			await publishGuide(user, stale.guide.guide_id, stale.rev - 1),
			{
				status: 409,
				code: "STALE_DRAFT",
			},
		);

		expect(clef.calls).toHaveLength(0);
	});

	it("holds an account to one new guide a day", async () => {
		const user = await author();
		await publishedGuide(user, "First");
		const { guide, rev } = await writtenGuide(user, "Second");
		await expectErrorCode(await publishGuide(user, guide.guide_id, rev), {
			status: 429,
			code: "GUIDE_DAILY_LIMIT",
		});
	});

	it("counts a refused first publish against attempts, not against new guides", async () => {
		const user = await author();
		const { guide, rev } = await writtenGuide(user);
		clef.text = { ...clef.text, contains_abuse: 0.9 };
		await expectErrorCode(await publishGuide(user, guide.guide_id, rev), {
			status: 422,
			code: "GUIDE_REJECTED",
		});
		clef.text = { ...clef.text, contains_abuse: 0.02 };
		await expectOk(await publishGuide(user, guide.guide_id, rev));
	});
});

// ---------- Public reads ----------

describe("GET /v1/guides/by-slug/:slug", () => {
	it("serves the published copy, shared-cacheable", async () => {
		const user = await author();
		const published = await publishedGuide(user, "Public one");
		const res = await request.get({
			path: `/v1/guides/by-slug/${published.slug}`,
		});
		await expectStatus(res, 200);
		expect(res.headers.get("Cache-Control")).toBe(
			"public, max-age=0, s-maxage=60",
		);
		expect(res.headers.get("Vary")).toBe("Cookie, Origin");
		const { guide } = (await res.json()) as {
			guide: { title: string; author: { user_id: string } };
		};
		expect(guide.title).toBe("Public one");
		expect(guide.author.user_id).toBe(user.userId);
	});

	it("serves the author's own read uncached, and another reader's shared", async () => {
		const user = await author();
		const reader = await makeUser();
		const published = await publishedGuide(user, "Author's own");
		const path = `/v1/guides/by-slug/${published.slug}`;

		const own = await request.get({ path, as: user });
		await expectStatus(own, 200);
		expect(own.headers.get("Cache-Control")).toBe("private, no-store");
		expect(own.headers.get("Vary")).toBe("Cookie, Origin");

		const other = await request.get({ path, as: reader });
		await expectStatus(other, 200);
		expect(other.headers.get("Cache-Control")).toBe(
			"public, max-age=0, s-maxage=60",
		);
		expect(other.headers.get("Vary")).toBe("Cookie, Origin");
	});

	it("404s a slug no published guide holds", async () => {
		await expectErrorCode(
			await request.get({ path: "/v1/guides/by-slug/no-such-guide" }),
			{
				status: 404,
				code: "NOT_FOUND",
			},
		);
	});
});

describe("GET /v1/guides", () => {
	it("lists published guides only, featured first", async () => {
		const a = await author();
		const b = await author();
		const older = await publishedGuide(a, "Older home guide");
		const newer = await publishedGuide(b, "Newer home guide");
		await writtenGuide(a, "Unpublished draft");
		await env.SHARE_DB.prepare(
			"UPDATE guides SET featured_at = datetime('now') WHERE guide_id = ?",
		)
			.bind(older.guide_id)
			.run();

		const res = await request.get({ path: "/v1/guides" });
		expect(res.headers.get("Cache-Control")).toBe(
			"public, max-age=0, s-maxage=60",
		);
		const { guides } = (await res.json()) as {
			guides: {
				guide_id: string;
				title: string;
				featured: boolean;
				excerpt: string;
			}[];
		};
		expect(guides[0].guide_id).toBe(older.guide_id);
		expect(guides[0].featured).toBe(true);
		expect(guides.some((g) => g.guide_id === newer.guide_id)).toBe(true);
		expect(guides.some((g) => g.title === "Unpublished draft")).toBe(false);
		expect(guides[0].excerpt).toBe("Settle on the river.");
	});
});

describe("GET /v1/users/me/guides", () => {
	it("lists the author's drafts and published guides", async () => {
		const user = await author();
		await publishedGuide(user, "Published");
		await createGuide(user, "Draft");
		const { guides } = await expectOk<{
			guides: { title: string; published: unknown }[];
		}>(await request.get({ path: "/v1/users/me/guides", as: user }));
		expect(guides.map((g) => g.title).sort()).toEqual(["Draft", "Published"]);
	});

	it("carries the published copy's excerpt, or a draft's working copy's", async () => {
		const user = await author();
		const published = await publishedGuide(user, "Published");
		// Edited since publish: the card still shows what a visitor reads.
		await expectOk(
			await saveGuide(user, published.guide_id, {
				title: "Published",
				doc: paragraphDoc("Rush the capital."),
				rev: published.rev,
			}),
		);
		await writtenGuide(user, "Draft", "Plant the farms.");
		const { guides } = await expectOk<{
			guides: { title: string; excerpt: string }[];
		}>(await request.get({ path: "/v1/users/me/guides", as: user }));
		expect(guides.map((g) => [g.title, g.excerpt]).sort()).toEqual([
			["Draft", "Plant the farms."],
			["Published", "Settle on the river."],
		]);
	});
});

describe("GET /v1/users/:user_id/guides", () => {
	it("lists one author's published guides, shared-cacheable", async () => {
		const user = await author();
		const other = await author();
		const published = await publishedGuide(user, "Listed");
		await createGuide(user, "Draft");
		await publishedGuide(other, "Someone else's");

		const res = await request.get({ path: `/v1/users/${user.userId}/guides` });
		expect(res.headers.get("Cache-Control")).toBe(
			"public, max-age=0, s-maxage=60",
		);
		const { guides } = await expectOk<{
			guides: {
				guide_id: string;
				slug: string;
				title: string;
				excerpt: string;
				first_published_at: string;
			}[];
		}>(res);
		expect(guides).toEqual([
			{
				guide_id: published.guide_id,
				slug: published.slug,
				title: "Listed",
				excerpt: "Settle on the river.",
				first_published_at: expect.any(String),
			},
		]);
	});

	it("drives the profile's has_guides flag off the same rule", async () => {
		const user = await author();
		const flag = async (): Promise<boolean> => {
			const body = await expectOk<{ has_guides: boolean }>(
				await request.get({ path: `/v1/users/${user.userId}` }),
			);
			return body.has_guides;
		};
		await createGuide(user, "Draft");
		expect(await flag()).toBe(false);

		const published = await publishedGuide(user, "Live");
		expect(await flag()).toBe(true);

		await env.SHARE_DB.prepare(
			"UPDATE guides SET taken_down_at = datetime('now') WHERE guide_id = ?",
		)
			.bind(published.guide_id)
			.run();
		expect(await flag()).toBe(false);
	});
});

// ---------- Delete and sweep ----------

describe("DELETE /v1/guides/:id", () => {
	it("removes the guide and its images", async () => {
		const user = await author();
		const published = await publishedGuide(user, "Doomed");
		await expectOk(await uploadGuideImage(user, published.guide_id));

		await expectOk(
			await request.delete({
				path: `/v1/guides/${published.guide_id}`,
				as: user,
			}),
		);
		await expectErrorCode(
			await request.get({ path: `/v1/guides/by-slug/${published.slug}` }),
			{
				status: 404,
				code: "NOT_FOUND",
			},
		);
		const listed = await env.SCREENSHOT_BUCKET.list({
			prefix: guideImagePrefix(published.guide_id),
		});
		expect(listed.objects).toHaveLength(0);
	});
});

describe("GET /v1/guides/:id/export", () => {
	function exportGuide(user: TestUser | undefined, guideId: string) {
		return request.get({ path: `/v1/guides/${guideId}/export`, as: user });
	}

	it("zips the working copy as Markdown beside every image it references", async () => {
		const user = await author();
		const guide = await createGuide(user, "Pics");
		const sized = await expectOk<UploadedImage>(
			await uploadGuideImage(user, guide.guide_id),
		);
		const plain = await expectOk<UploadedImage>(
			await uploadGuideImage(user, guide.guide_id),
		);
		// Uploaded and never placed in the text: not in the export.
		await expectOk(await uploadGuideImage(user, guide.guide_id));
		await expectOk(
			await saveGuide(user, guide.guide_id, {
				title: "Pics",
				doc: {
					type: "doc",
					content: [
						{ type: "paragraph", content: [{ type: "text", text: "Look." }] },
						{
							type: "image",
							attrs: { src: sized.image.url, width: 320, height: 240 },
						},
						{ type: "image", attrs: { src: plain.image.url } },
						// The same image twice is one file.
						{ type: "image", attrs: { src: plain.image.url } },
					],
				},
				rev: guide.rev,
			}),
		);

		const res = await exportGuide(user, guide.guide_id);
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toBe("application/zip");
		expect(res.headers.get("Cache-Control")).toBe("private, no-store");
		expect(res.headers.get("Content-Disposition")).toContain(
			'filename="pics.zip"',
		);
		expect(res.headers.get("Access-Control-Expose-Headers")).toBe(
			"Content-Disposition",
		);

		const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
		const sizedPath = `images/${sized.image.image_id}.webp`;
		const plainPath = `images/${plain.image.image_id}.webp`;
		expect(Object.keys(files).sort()).toEqual(
			["pics.md", sizedPath, plainPath].sort(),
		);
		expect(strFromU8(files["pics.md"])).toBe(
			[
				"# Pics",
				"",
				"Look.",
				"",
				`<img src="${sizedPath}" alt="" width="320" height="240">`,
				"",
				`![](${plainPath})`,
				"",
				`![](${plainPath})`,
				"",
			].join("\n"),
		);
		const stored = await env.SCREENSHOT_BUCKET.get(
			guideImageKey(guide.guide_id, plain.image.image_id),
		);
		expect(files[plainPath]).toEqual(
			new Uint8Array(await stored!.arrayBuffer()),
		);
	});

	it("leaves out an image whose object is missing and finishes the ZIP", async () => {
		const user = await author();
		const guide = await createGuide(user, "Lost");
		const lost = await expectOk<UploadedImage>(
			await uploadGuideImage(user, guide.guide_id),
		);
		const kept = await expectOk<UploadedImage>(
			await uploadGuideImage(user, guide.guide_id),
		);
		await expectOk(
			await saveGuide(user, guide.guide_id, {
				title: "Lost",
				doc: {
					type: "doc",
					content: [
						{ type: "image", attrs: { src: lost.image.url } },
						{ type: "image", attrs: { src: kept.image.url } },
					],
				},
				rev: guide.rev,
			}),
		);
		await env.SCREENSHOT_BUCKET.delete(
			guideImageKey(guide.guide_id, lost.image.image_id),
		);

		const res = await exportGuide(user, guide.guide_id);
		expect(res.status).toBe(200);
		const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
		const lostPath = `images/${lost.image.image_id}.webp`;
		const keptPath = `images/${kept.image.image_id}.webp`;
		expect(Object.keys(files).sort()).toEqual(["lost.md", keptPath].sort());
		// The Markdown still names the missing image.
		expect(strFromU8(files["lost.md"])).toBe(
			["# Lost", "", `![](${lostPath})`, "", `![](${keptPath})`, ""].join("\n"),
		);
	});

	it("names a published guide's files by its slug, and holds the working copy", async () => {
		const user = await author();
		const published = await publishedGuide(user, "Exported guide");
		await expectOk(
			await saveGuide(user, published.guide_id, {
				title: "Exported guide, revised",
				doc: paragraphDoc("Not published yet."),
				rev: published.rev,
			}),
		);

		const res = await exportGuide(user, published.guide_id);
		expect(res.headers.get("Content-Disposition")).toContain(
			`filename="${published.slug}.zip"`,
		);
		const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
		expect(strFromU8(files[`${published.slug}.md`])).toBe(
			"# Exported guide, revised\n\nNot published yet.\n",
		);
	});

	it("is the author's alone", async () => {
		const user = await author();
		const guide = await publishedGuide(user);
		await expectErrorCode(await exportGuide(await makeUser(), guide.guide_id), {
			status: 404,
			code: "NOT_FOUND",
		});
		await expectErrorCode(await exportGuide(undefined, guide.guide_id), {
			status: 401,
			code: "UNAUTHORIZED",
		});
	});

	it("refuses past the hourly ceiling", async () => {
		const user = await makeUser();
		const guide = await createGuide(user, "Twice");
		await withVar("GUIDE_EXPORTS_PER_HOUR", "1", async () => {
			const first = await exportGuide(user, guide.guide_id);
			expect(first.status).toBe(200);
			await first.arrayBuffer();
			await expectErrorCode(await exportGuide(user, guide.guide_id), {
				status: 429,
				code: "RATE_LIMIT_GUIDE_EXPORT",
			});
		});
	});
});

describe("sweepGuideImages", () => {
	it("deletes a day-old image no document references and keeps referenced ones", async () => {
		const user = await author();
		const guide = await createGuide(user, "Sweep");
		const kept = await expectOk<UploadedImage>(
			await uploadGuideImage(user, guide.guide_id),
		);
		const dropped = await expectOk<UploadedImage>(
			await uploadGuideImage(user, guide.guide_id),
		);
		await expectOk(
			await saveGuide(user, guide.guide_id, {
				title: "Sweep",
				doc: {
					type: "doc",
					content: [{ type: "image", attrs: { src: kept.image.url } }],
				},
				rev: guide.rev,
			}),
		);
		await env.SHARE_DB.prepare(
			"UPDATE guide_images SET created_at = datetime('now', '-2 days') WHERE guide_id = ?",
		)
			.bind(guide.guide_id)
			.run();

		await sweepGuideImages(
			env as unknown as Parameters<typeof sweepGuideImages>[0],
		);

		const ids = await env.SHARE_DB.prepare(
			"SELECT image_id FROM guide_images WHERE guide_id = ?",
		)
			.bind(guide.guide_id)
			.all<{ image_id: string }>();
		expect((ids.results ?? []).map((r) => r.image_id)).toEqual([
			kept.image.image_id,
		]);
		expect(
			await env.SCREENSHOT_BUCKET.get(
				`${guideImagePrefix(guide.guide_id)}${dropped.image.image_id}.webp`,
			),
		).toBeNull();
	});
});
