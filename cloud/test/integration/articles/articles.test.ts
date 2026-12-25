// The article endpoints end to end (issue #401): drafts, autosave validation,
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
	createArticle,
	installClefStub,
	paragraphDoc,
	publishedArticle,
	publishArticle,
	saveArticle,
	uploadArticleImage,
	writtenArticle,
	type ClefStub,
	type OwnerArticle,
} from "./helpers";
import { CONTEXT, QUESTIONS } from "../../../src/articles/clef";
import { sweepArticleImages } from "../../../src/articles/sweep";
import {
	ARTICLE_DRAFTS_MAX,
	ARTICLE_TEXT_MAX,
} from "../../../../src/lib/articles/content";
import {
	articleImageKey,
	articleImagePrefix,
} from "../../../../src/lib/articles/public-urls";

beforeAll(async () => {
	await applyD1Migrations(env.SHARE_DB, env.TEST_MIGRATIONS);
});

let clef: ClefStub;
beforeEach(() => {
	clef = installClefStub();
});

function imageSrc(articleId: string, imageId: string): string {
	return `${env.SCREENSHOT_BASE_URL}/${articleImagePrefix(articleId)}${imageId}.webp`;
}

interface UploadedImage {
	image: { image_id: string; url: string; width: number; height: number };
}

// ---------- Drafts ----------

describe("POST /v1/articles", () => {
	it("creates a draft with an empty working copy", async () => {
		const user = await makeUser();
		const article = await createArticle(user, "  My article  ");
		expect(article.title).toBe("My article");
		expect(article.slug).toBeNull();
		expect(article.published).toBeNull();
		expect(article.has_unpublished_changes).toBe(true);
		expect(article.doc).toEqual({
			type: "doc",
			content: [{ type: "paragraph" }],
		});
	});

	it("refuses a draft past the unpublished-drafts cap", async () => {
		const user = await makeUser();
		for (let i = 0; i < ARTICLE_DRAFTS_MAX; i++) await createArticle(user);
		await expectErrorCode(
			await request.post({ path: "/v1/articles", as: user, body: {} }),
			{ status: 409, code: "ARTICLE_DRAFT_LIMIT" },
		);
	});

	it("requires a session", async () => {
		await expectErrorCode(
			await request.post({ path: "/v1/articles", body: {} }),
			{
				status: 401,
				code: "UNAUTHORIZED",
			},
		);
	});
});

describe("GET /v1/articles/:id", () => {
	it("is the author's alone", async () => {
		const user = await makeUser();
		const other = await makeUser();
		const article = await createArticle(user);
		await expectOk(
			await request.get({
				path: `/v1/articles/${article.article_id}`,
				as: user,
			}),
		);
		await expectErrorCode(
			await request.get({
				path: `/v1/articles/${article.article_id}`,
				as: other,
			}),
			{ status: 404, code: "NOT_FOUND" },
		);
	});
});

// ---------- Autosave ----------

describe("PATCH /v1/articles/:id", () => {
	it("stores the schema's output, dropping attributes it does not name", async () => {
		const user = await makeUser();
		const article = await createArticle(user);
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
			await saveArticle(user, article.article_id, {
				title: "T",
				doc,
				rev: article.rev,
			}),
		);
		expect(saved.rev).toBe(article.rev + 1);

		const { article: loaded } = await expectOk<{ article: OwnerArticle }>(
			await request.get({
				path: `/v1/articles/${article.article_id}`,
				as: user,
			}),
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
		const article = await createArticle(user);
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
			await saveArticle(user, article.article_id, {
				title: "T",
				doc,
				rev: article.rev,
			}),
		);

		const { article: loaded } = await expectOk<{ article: OwnerArticle }>(
			await request.get({
				path: `/v1/articles/${article.article_id}`,
				as: user,
			}),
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
		const article = await createArticle(user);
		await expectErrorCode(
			await saveArticle(user, article.article_id, {
				title: "T",
				doc,
				rev: article.rev,
			}),
			{ status: 400, code: "INVALID_ARTICLE" },
		);
	});

	it("refuses nesting past the depth limit", async () => {
		const user = await makeUser();
		const article = await createArticle(user);
		let node: unknown = {
			type: "paragraph",
			content: [{ type: "text", text: "deep" }],
		};
		for (let i = 0; i < 40; i++) node = { type: "blockquote", content: [node] };
		await expectErrorCode(
			await saveArticle(user, article.article_id, {
				title: "T",
				doc: { type: "doc", content: [node] },
				rev: article.rev,
			}),
			{ status: 400, code: "INVALID_ARTICLE" },
		);
	});

	it("refuses text over the cap", async () => {
		const user = await makeUser();
		const article = await createArticle(user);
		await expectErrorCode(
			await saveArticle(user, article.article_id, {
				title: "T",
				doc: paragraphDoc("x".repeat(ARTICLE_TEXT_MAX + 1)),
				rev: article.rev,
			}),
			{ status: 400, code: "ARTICLE_TOO_LONG" },
		);
	});

	it("refuses a body over the cap that declares no Content-Length", async () => {
		const user = await makeUser();
		const article = await createArticle(user);
		const bytes = new TextEncoder().encode(
			JSON.stringify({
				title: "T",
				doc: paragraphDoc("x".repeat(1024 * 1024)),
				rev: article.rev,
			}),
		);
		// A stream body goes out chunked, with no Content-Length to check.
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(bytes);
				controller.close();
			},
		});
		const req = new Request(`http://test/v1/articles/${article.article_id}`, {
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
		const article = await createArticle(user);
		await expectOk(
			await saveArticle(user, article.article_id, {
				title: "A",
				doc: paragraphDoc("a"),
				rev: article.rev,
			}),
		);
		await expectErrorCode(
			await saveArticle(user, article.article_id, {
				title: "B",
				doc: paragraphDoc("b"),
				rev: article.rev,
			}),
			{ status: 409, code: "STALE_DRAFT" },
		);
	});

	it("is not classified", async () => {
		const user = await makeUser();
		await writtenArticle(user);
		expect(clef.calls).toHaveLength(0);
	});

	it("404s another user's article", async () => {
		const user = await makeUser();
		const other = await makeUser();
		const article = await createArticle(user);
		await expectErrorCode(
			await saveArticle(other, article.article_id, {
				title: "T",
				doc: paragraphDoc("x"),
				rev: article.rev,
			}),
			{ status: 404, code: "NOT_FOUND" },
		);
	});
});

// ---------- Images ----------

describe("POST /v1/articles/:id/images", () => {
	it("stores an accepted image that a save can then reference", async () => {
		const user = await author();
		const article = await createArticle(user, "Pics");
		const { image } = await expectOk<UploadedImage>(
			await uploadArticleImage(user, article.article_id),
		);
		expect(image.url).toBe(imageSrc(article.article_id, image.image_id));
		const stored = await env.SCREENSHOT_BUCKET.get(
			`${articleImagePrefix(article.article_id)}${image.image_id}.webp`,
		);
		expect(stored).not.toBeNull();

		await expectOk(
			await saveArticle(user, article.article_id, {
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
				rev: article.rev,
			}),
		);
		const { article: loaded } = await expectOk<{ article: OwnerArticle }>(
			await request.get({
				path: `/v1/articles/${article.article_id}`,
				as: user,
			}),
		);
		expect(loaded.doc.content[0]).toEqual({
			type: "image",
			attrs: { src: image.url, width: 320, height: 240 },
		});
	});

	it("stores an image under the screenshot upload's long-edge floor", async () => {
		const user = await author();
		const article = await createArticle(user);
		const { image } = await expectOk<UploadedImage>(
			await uploadArticleImage(
				user,
				article.article_id,
				tooSmallScreenshotBytes(),
			),
		);
		expect(image).toMatchObject({ width: 320, height: 240 });
		expect(clef.calls).toHaveLength(1);
	});

	it("refuses an image src naming no image of this article", async () => {
		const user = await makeUser();
		const article = await createArticle(user);
		await expectErrorCode(
			await saveArticle(user, article.article_id, {
				title: "T",
				doc: {
					type: "doc",
					content: [
						{
							type: "image",
							attrs: { src: imageSrc(article.article_id, "a".repeat(21)) },
						},
					],
				},
				rev: article.rev,
			}),
			{ status: 400, code: "UNKNOWN_IMAGE" },
		);
	});

	it("refuses an image in the classifier's review band rather than queueing it", async () => {
		const user = await author();
		const article = await createArticle(user);
		clef.image = { ...clef.image, contains_nsfw: 0.5 };
		await expectErrorCode(await uploadArticleImage(user, article.article_id), {
			status: 422,
			code: "ARTICLE_IMAGE_REJECTED",
		});
		const rows = await env.SHARE_DB.prepare(
			"SELECT COUNT(*) AS n FROM article_images WHERE article_id = ?",
		)
			.bind(article.article_id)
			.first<{ n: number }>();
		expect(rows?.n).toBe(0);
	});

	it("refuses without accepted terms, before spending a Clef call", async () => {
		const user = await makeUser();
		const article = await createArticle(user);
		await expectErrorCode(await uploadArticleImage(user, article.article_id), {
			status: 403,
			code: "TERMS_NOT_ACCEPTED",
		});
		expect(clef.calls).toHaveLength(0);
	});

	it("writes the call to the AI ledger as an article image", async () => {
		const user = await author();
		const article = await createArticle(user);
		await expectOk(await uploadArticleImage(user, article.article_id));
		// 1,742 is the usage the stubbed image answer reports.
		expect(await aiUsageRows(user.userId)).toEqual([
			{
				feature: "article_image",
				ip_address: null,
				input_tokens: 1742,
				cached_input_tokens: 0,
				output_tokens: 0,
			},
		]);
	});

	it("refuses once the classifier's daily ceiling is spent, before the classifier", async () => {
		const user = await author();
		const article = await createArticle(user);
		// 5M Clef input tokens at $0.24/M: $1.20 against the 50-cent default.
		await withAiSpend("screenshot", "start of day", 5_000_000, async () => {
			const res = await uploadArticleImage(user, article.article_id);
			expect(res.status).toBe(429);
			const body = await res.json<{ error: string; code: string }>();
			expect(body.code).toBe("RATE_LIMIT_CLASSIFIER_DAILY");
			// The message names an article image, not a screenshot.
			expect(body.error).toMatch(/^Image screening/);
		});
		expect(clef.calls).toHaveLength(0);
	});
});

// ---------- Publish ----------

describe("POST /v1/articles/:id/publish", () => {
	it("sends the flattened article in the state, beside the context", async () => {
		const user = await author();
		const { article, rev } = await writtenArticle(
			user,
			"Opening",
			"Settle on the river.",
		);
		await expectOk(await publishArticle(user, article.article_id, rev));
		expect(clef.calls).toHaveLength(1);
		expect(clef.calls[0].body).toEqual({
			model: "clef",
			state: { context: CONTEXT, article: "Opening\n\nSettle on the river." },
			questions: QUESTIONS,
		});
	});

	it("publishes the working copy and fixes the slug at first publish", async () => {
		const user = await author();
		const published = await publishedArticle(user, "Rome: The Opening!");
		expect(published.slug).toBe("rome-the-opening");
		expect(published.published?.title).toBe("Rome: The Opening!");
		expect(published.has_unpublished_changes).toBe(false);

		// A title edit and a republish keep the slug.
		const { rev } = await expectOk<{ rev: number }>(
			await saveArticle(user, published.article_id, {
				title: "Rome, revisited",
				doc: paragraphDoc("New text."),
				rev: published.rev,
			}),
		);
		const { article: again } = await expectOk<{ article: OwnerArticle }>(
			await publishArticle(user, published.article_id, rev),
		);
		expect(again.slug).toBe("rome-the-opening");
		expect(again.published?.title).toBe("Rome, revisited");
	});

	it("gives a colliding title a numbered slug", async () => {
		const a = await author();
		const b = await author();
		const first = await publishedArticle(a, "Same Title");
		const second = await publishedArticle(b, "Same Title");
		expect(first.slug).toBe("same-title");
		expect(second.slug).toBe("same-title-2");
	});

	it("does not let a slug shadow an articles route", async () => {
		const user = await author();
		const published = await publishedArticle(user, "Mine");
		expect(published.slug).toBe("mine-article");
	});

	it("refuses a failing article and names the question", async () => {
		const user = await author();
		const { article, rev } = await writtenArticle(user);
		clef.text = { ...clef.text, contains_profanity: 0.9 };
		const res = await publishArticle(user, article.article_id, rev);
		expect(res.status).toBe(422);
		const body = (await res.json()) as {
			code: string;
			questions: string[];
			error: string;
		};
		expect(body.code).toBe("ARTICLE_REJECTED");
		expect(body.questions).toEqual(["contains_profanity"]);
		expect(body.error).toContain("strong profanity");

		const { article: loaded } = await expectOk<{ article: OwnerArticle }>(
			await request.get({
				path: `/v1/articles/${article.article_id}`,
				as: user,
			}),
		);
		expect(loaded.published).toBeNull();
		expect(loaded.slug).toBeNull();
	});

	it("leaves the published version live when a publish of changes is refused", async () => {
		const user = await author();
		const published = await publishedArticle(user, "Live article");
		const { rev } = await expectOk<{ rev: number }>(
			await saveArticle(user, published.article_id, {
				title: "Live article",
				doc: paragraphDoc("Something refused."),
				rev: published.rev,
			}),
		);
		clef.text = { ...clef.text, is_advertising: 0.95 };
		await expectErrorCode(
			await publishArticle(user, published.article_id, rev),
			{
				status: 422,
				code: "ARTICLE_REJECTED",
			},
		);

		const { article: live } = await expectOk<{ article: { doc: unknown } }>(
			await request.get({ path: `/v1/articles/by-slug/${published.slug}` }),
		);
		expect(live.doc).toEqual(paragraphDoc("Settle on the river."));
		const { article: own } = await expectOk<{ article: OwnerArticle }>(
			await request.get({
				path: `/v1/articles/${published.article_id}`,
				as: user,
			}),
		);
		expect(own.doc).toEqual(paragraphDoc("Something refused."));
		expect(own.has_unpublished_changes).toBe(true);
	});

	it("refuses when the classifier is unavailable, and changes nothing", async () => {
		const user = await author();
		const { article, rev } = await writtenArticle(user);
		clef.fail = true;
		await expectErrorCode(await publishArticle(user, article.article_id, rev), {
			status: 503,
			code: "CLASSIFIER_UNAVAILABLE",
		});
		const { article: loaded } = await expectOk<{ article: OwnerArticle }>(
			await request.get({
				path: `/v1/articles/${article.article_id}`,
				as: user,
			}),
		);
		expect(loaded.published).toBeNull();
	});

	it("writes the call to the AI ledger at the tokens the reply reported", async () => {
		const user = await author();
		const { article, rev } = await writtenArticle(user);
		await expectOk(await publishArticle(user, article.article_id, rev));
		// 812 is the usage the stubbed text answer reports.
		expect(await aiUsageRows(user.userId)).toEqual([
			{
				feature: "article_text",
				ip_address: null,
				input_tokens: 812,
				cached_input_tokens: 0,
				output_tokens: 0,
			},
		]);
	});

	it("refuses once the month's AI budget is spent, and changes nothing", async () => {
		const user = await author();
		const { article, rev } = await writtenArticle(user);
		// One pool for every feature. 4M ask input tokens at $0.30/M: $1.20
		// against a $1 budget.
		await withAiSpend("ask", "start of month", 4_000_000, async () => {
			await withVar("AI_MONTHLY_BUDGET_USD", "1", async () => {
				await expectErrorCode(
					await publishArticle(user, article.article_id, rev),
					{
						status: 429,
						code: "RATE_LIMIT_AI_BUDGET",
					},
				);
			});
		});
		expect(clef.calls).toHaveLength(0);
		const { article: loaded } = await expectOk<{ article: OwnerArticle }>(
			await request.get({
				path: `/v1/articles/${article.article_id}`,
				as: user,
			}),
		);
		expect(loaded.published).toBeNull();
	});

	it("refuses once the classifier's daily ceiling is spent", async () => {
		const user = await author();
		const { article, rev } = await writtenArticle(user);
		// 5M Clef input tokens at $0.24/M: $1.20 against the 50-cent default.
		await withAiSpend("article_image", "start of day", 5_000_000, async () => {
			await expectErrorCode(
				await publishArticle(user, article.article_id, rev),
				{
					status: 429,
					code: "RATE_LIMIT_CLASSIFIER_DAILY",
				},
			);
		});
		expect(clef.calls).toHaveLength(0);
	});

	it("refuses before the classifier without terms, a title, text or the current revision", async () => {
		const noTerms = await makeUser();
		const draft = await writtenArticle(noTerms);
		await expectErrorCode(
			await publishArticle(noTerms, draft.article.article_id, draft.rev),
			{
				status: 403,
				code: "TERMS_NOT_ACCEPTED",
			},
		);

		const user = await author();
		const untitled = await writtenArticle(user, "");
		await expectErrorCode(
			await publishArticle(user, untitled.article.article_id, untitled.rev),
			{
				status: 400,
				code: "TITLE_REQUIRED",
			},
		);

		const empty = await createArticle(user, "Empty");
		await expectErrorCode(
			await publishArticle(user, empty.article_id, empty.rev),
			{
				status: 400,
				code: "EMPTY_ARTICLE",
			},
		);

		const stale = await writtenArticle(user);
		await expectErrorCode(
			await publishArticle(user, stale.article.article_id, stale.rev - 1),
			{
				status: 409,
				code: "STALE_DRAFT",
			},
		);

		expect(clef.calls).toHaveLength(0);
	});

	it("holds an account to one new article a day", async () => {
		const user = await author();
		await publishedArticle(user, "First");
		const { article, rev } = await writtenArticle(user, "Second");
		await expectErrorCode(await publishArticle(user, article.article_id, rev), {
			status: 429,
			code: "ARTICLE_DAILY_LIMIT",
		});
	});

	it("counts a refused first publish against attempts, not against new articles", async () => {
		const user = await author();
		const { article, rev } = await writtenArticle(user);
		clef.text = { ...clef.text, contains_abuse: 0.9 };
		await expectErrorCode(await publishArticle(user, article.article_id, rev), {
			status: 422,
			code: "ARTICLE_REJECTED",
		});
		clef.text = { ...clef.text, contains_abuse: 0.02 };
		await expectOk(await publishArticle(user, article.article_id, rev));
	});
});

// ---------- Public reads ----------

describe("GET /v1/articles/by-slug/:slug", () => {
	it("serves the published copy, shared-cacheable", async () => {
		const user = await author();
		const published = await publishedArticle(user, "Public one");
		const res = await request.get({
			path: `/v1/articles/by-slug/${published.slug}`,
		});
		await expectStatus(res, 200);
		expect(res.headers.get("Cache-Control")).toBe(
			"public, max-age=0, s-maxage=60",
		);
		expect(res.headers.get("Vary")).toBe("Cookie, Origin");
		const { article } = (await res.json()) as {
			article: { title: string; author: { user_id: string } };
		};
		expect(article.title).toBe("Public one");
		expect(article.author.user_id).toBe(user.userId);
	});

	it("serves the author's own read uncached, and another reader's shared", async () => {
		const user = await author();
		const reader = await makeUser();
		const published = await publishedArticle(user, "Author's own");
		const path = `/v1/articles/by-slug/${published.slug}`;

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

	it("404s a slug no published article holds", async () => {
		await expectErrorCode(
			await request.get({ path: "/v1/articles/by-slug/no-such-article" }),
			{
				status: 404,
				code: "NOT_FOUND",
			},
		);
	});
});

describe("GET /v1/articles", () => {
	it("lists published articles only, featured first", async () => {
		const a = await author();
		const b = await author();
		const older = await publishedArticle(a, "Older home article");
		const newer = await publishedArticle(b, "Newer home article");
		await writtenArticle(a, "Unpublished draft");
		await env.SHARE_DB.prepare(
			"UPDATE articles SET featured_at = datetime('now') WHERE article_id = ?",
		)
			.bind(older.article_id)
			.run();

		const res = await request.get({ path: "/v1/articles" });
		expect(res.headers.get("Cache-Control")).toBe(
			"public, max-age=0, s-maxage=60",
		);
		const { articles } = (await res.json()) as {
			articles: {
				article_id: string;
				title: string;
				featured: boolean;
				excerpt: string;
			}[];
		};
		expect(articles[0].article_id).toBe(older.article_id);
		expect(articles[0].featured).toBe(true);
		expect(articles.some((g) => g.article_id === newer.article_id)).toBe(true);
		expect(articles.some((g) => g.title === "Unpublished draft")).toBe(false);
		expect(articles[0].excerpt).toBe("Settle on the river.");
	});

	it("carries the first image of the published document, or null", async () => {
		const user = await author();
		// A second author: a user can publish one new article a day.
		const plain = await publishedArticle(await author(), "No pictures");
		const draft = await createArticle(user, "Pictures");
		const upload = async (): Promise<string> =>
			(
				await expectOk<{ image: { url: string } }>(
					await uploadArticleImage(user, draft.article_id),
				)
			).image.url;
		const [first, second] = [await upload(), await upload()];
		const { rev } = await expectOk<{ rev: number }>(
			await saveArticle(user, draft.article_id, {
				title: "Pictures",
				doc: {
					type: "doc",
					content: [
						...paragraphDoc("Settle on the river.").content,
						{ type: "image", attrs: { src: first } },
						{ type: "image", attrs: { src: second } },
					],
				},
				rev: draft.rev,
			}),
		);
		await expectOk(await publishArticle(user, draft.article_id, rev));

		const { articles } = await expectOk<{
			articles: { article_id: string; image_url: string | null }[];
		}>(await request.get({ path: "/v1/articles" }));
		const imageOf = (id: string) =>
			articles.find((g) => g.article_id === id)?.image_url;
		expect(imageOf(draft.article_id)).toBe(first);
		expect(imageOf(plain.article_id)).toBeNull();
	});
});

describe("GET /v1/users/me/articles", () => {
	it("lists the author's drafts and published articles", async () => {
		const user = await author();
		await publishedArticle(user, "Published");
		await createArticle(user, "Draft");
		const { articles } = await expectOk<{
			articles: { title: string; published: unknown }[];
		}>(await request.get({ path: "/v1/users/me/articles", as: user }));
		expect(articles.map((g) => g.title).sort()).toEqual(["Draft", "Published"]);
	});

	it("carries the published copy's excerpt, or a draft's working copy's", async () => {
		const user = await author();
		const published = await publishedArticle(user, "Published");
		// Edited since publish: the card still shows what a visitor reads.
		await expectOk(
			await saveArticle(user, published.article_id, {
				title: "Published",
				doc: paragraphDoc("Rush the capital."),
				rev: published.rev,
			}),
		);
		await writtenArticle(user, "Draft", "Plant the farms.");
		const { articles } = await expectOk<{
			articles: { title: string; excerpt: string }[];
		}>(await request.get({ path: "/v1/users/me/articles", as: user }));
		expect(articles.map((g) => [g.title, g.excerpt]).sort()).toEqual([
			["Draft", "Plant the farms."],
			["Published", "Settle on the river."],
		]);
	});
});

describe("GET /v1/users/:user_id/articles", () => {
	it("lists one author's published articles, shared-cacheable", async () => {
		const user = await author();
		const other = await author();
		const published = await publishedArticle(user, "Listed");
		await createArticle(user, "Draft");
		await publishedArticle(other, "Someone else's");

		const res = await request.get({
			path: `/v1/users/${user.userId}/articles`,
		});
		expect(res.headers.get("Cache-Control")).toBe(
			"public, max-age=0, s-maxage=60",
		);
		const { articles } = await expectOk<{
			articles: {
				article_id: string;
				slug: string;
				title: string;
				excerpt: string;
				first_published_at: string;
			}[];
		}>(res);
		expect(articles).toEqual([
			{
				article_id: published.article_id,
				slug: published.slug,
				title: "Listed",
				excerpt: "Settle on the river.",
				first_published_at: expect.any(String),
			},
		]);
	});

	it("drives the profile's has_articles flag off the same rule", async () => {
		const user = await author();
		const flag = async (): Promise<boolean> => {
			const body = await expectOk<{ has_articles: boolean }>(
				await request.get({ path: `/v1/users/${user.userId}` }),
			);
			return body.has_articles;
		};
		await createArticle(user, "Draft");
		expect(await flag()).toBe(false);

		const published = await publishedArticle(user, "Live");
		expect(await flag()).toBe(true);

		await env.SHARE_DB.prepare(
			"UPDATE articles SET taken_down_at = datetime('now') WHERE article_id = ?",
		)
			.bind(published.article_id)
			.run();
		expect(await flag()).toBe(false);
	});
});

// ---------- Delete and sweep ----------

describe("DELETE /v1/articles/:id", () => {
	it("removes the article and its images", async () => {
		const user = await author();
		const published = await publishedArticle(user, "Doomed");
		await expectOk(await uploadArticleImage(user, published.article_id));

		await expectOk(
			await request.delete({
				path: `/v1/articles/${published.article_id}`,
				as: user,
			}),
		);
		await expectErrorCode(
			await request.get({ path: `/v1/articles/by-slug/${published.slug}` }),
			{
				status: 404,
				code: "NOT_FOUND",
			},
		);
		const listed = await env.SCREENSHOT_BUCKET.list({
			prefix: articleImagePrefix(published.article_id),
		});
		expect(listed.objects).toHaveLength(0);
	});
});

describe("GET /v1/articles/:id/export", () => {
	function exportArticle(user: TestUser | undefined, articleId: string) {
		return request.get({ path: `/v1/articles/${articleId}/export`, as: user });
	}

	it("zips the working copy as Markdown beside every image it references", async () => {
		const user = await author();
		const article = await createArticle(user, "Pics");
		const sized = await expectOk<UploadedImage>(
			await uploadArticleImage(user, article.article_id),
		);
		const plain = await expectOk<UploadedImage>(
			await uploadArticleImage(user, article.article_id),
		);
		// Uploaded and never placed in the text: not in the export.
		await expectOk(await uploadArticleImage(user, article.article_id));
		await expectOk(
			await saveArticle(user, article.article_id, {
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
				rev: article.rev,
			}),
		);

		const res = await exportArticle(user, article.article_id);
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
			articleImageKey(article.article_id, plain.image.image_id),
		);
		expect(files[plainPath]).toEqual(
			new Uint8Array(await stored!.arrayBuffer()),
		);
	});

	it("leaves out an image whose object is missing and finishes the ZIP", async () => {
		const user = await author();
		const article = await createArticle(user, "Lost");
		const lost = await expectOk<UploadedImage>(
			await uploadArticleImage(user, article.article_id),
		);
		const kept = await expectOk<UploadedImage>(
			await uploadArticleImage(user, article.article_id),
		);
		await expectOk(
			await saveArticle(user, article.article_id, {
				title: "Lost",
				doc: {
					type: "doc",
					content: [
						{ type: "image", attrs: { src: lost.image.url } },
						{ type: "image", attrs: { src: kept.image.url } },
					],
				},
				rev: article.rev,
			}),
		);
		await env.SCREENSHOT_BUCKET.delete(
			articleImageKey(article.article_id, lost.image.image_id),
		);

		const res = await exportArticle(user, article.article_id);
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

	it("names a published article's files by its slug, and holds the working copy", async () => {
		const user = await author();
		const published = await publishedArticle(user, "Exported article");
		await expectOk(
			await saveArticle(user, published.article_id, {
				title: "Exported article, revised",
				doc: paragraphDoc("Not published yet."),
				rev: published.rev,
			}),
		);

		const res = await exportArticle(user, published.article_id);
		expect(res.headers.get("Content-Disposition")).toContain(
			`filename="${published.slug}.zip"`,
		);
		const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
		expect(strFromU8(files[`${published.slug}.md`])).toBe(
			"# Exported article, revised\n\nNot published yet.\n",
		);
	});

	it("is the author's alone", async () => {
		const user = await author();
		const article = await publishedArticle(user);
		await expectErrorCode(
			await exportArticle(await makeUser(), article.article_id),
			{
				status: 404,
				code: "NOT_FOUND",
			},
		);
		await expectErrorCode(await exportArticle(undefined, article.article_id), {
			status: 401,
			code: "UNAUTHORIZED",
		});
	});

	it("refuses past the hourly ceiling", async () => {
		const user = await makeUser();
		const article = await createArticle(user, "Twice");
		await withVar("ARTICLE_EXPORTS_PER_HOUR", "1", async () => {
			const first = await exportArticle(user, article.article_id);
			expect(first.status).toBe(200);
			await first.arrayBuffer();
			await expectErrorCode(await exportArticle(user, article.article_id), {
				status: 429,
				code: "RATE_LIMIT_ARTICLE_EXPORT",
			});
		});
	});
});

describe("sweepArticleImages", () => {
	it("deletes a day-old image no document references and keeps referenced ones", async () => {
		const user = await author();
		const article = await createArticle(user, "Sweep");
		const kept = await expectOk<UploadedImage>(
			await uploadArticleImage(user, article.article_id),
		);
		const dropped = await expectOk<UploadedImage>(
			await uploadArticleImage(user, article.article_id),
		);
		await expectOk(
			await saveArticle(user, article.article_id, {
				title: "Sweep",
				doc: {
					type: "doc",
					content: [{ type: "image", attrs: { src: kept.image.url } }],
				},
				rev: article.rev,
			}),
		);
		await env.SHARE_DB.prepare(
			"UPDATE article_images SET created_at = datetime('now', '-2 days') WHERE article_id = ?",
		)
			.bind(article.article_id)
			.run();

		await sweepArticleImages(
			env as unknown as Parameters<typeof sweepArticleImages>[0],
		);

		const ids = await env.SHARE_DB.prepare(
			"SELECT image_id FROM article_images WHERE article_id = ?",
		)
			.bind(article.article_id)
			.all<{ image_id: string }>();
		expect((ids.results ?? []).map((r) => r.image_id)).toEqual([
			kept.image.image_id,
		]);
		expect(
			await env.SCREENSHOT_BUCKET.get(
				`${articleImagePrefix(article.article_id)}${dropped.image.image_id}.webp`,
			),
		).toBeNull();
	});
});
