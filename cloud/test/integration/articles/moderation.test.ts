// Article moderation after publication (issue #401): reports, the admin queue,
// takedown and the home panel's star.

import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectErrorCode, expectOk } from "../../helpers/assertions";
import { makeSiteAdmin, makeUser, type TestUser } from "../../helpers/builders";
import { request } from "../../helpers/requests";
import {
	author,
	installClefStub,
	publishedArticle,
	uploadArticleImage,
	writtenArticle,
} from "./helpers";
import { PER_USER_ARTICLE_REPORTS_PER_HOUR } from "../../../src/articles/moderation";
import { articleImagePrefix } from "../../../../src/lib/articles/public-urls";

let admin: TestUser;
beforeAll(async () => {
	await applyD1Migrations(env.SHARE_DB, env.TEST_MIGRATIONS);
	admin = await makeSiteAdmin();
});

beforeEach(() => {
	installClefStub();
});

function report(user: TestUser, articleId: string, reason = "profanity") {
	return request.post({
		path: `/v1/articles/${articleId}/report`,
		as: user,
		body: { reason },
	});
}

function moderate(articleId: string, action: string, as: TestUser = admin) {
	return request.post({
		path: `/v1/admin/articles/${articleId}/moderate`,
		as,
		body: { action },
	});
}

interface QueueRow {
	article_id: string;
	featured: boolean;
	reports: { reason: string }[];
}

async function adminList(): Promise<{
	queue: QueueRow[];
	featured: QueueRow[];
}> {
	return expectOk(await request.get({ path: "/v1/admin/articles", as: admin }));
}

describe("POST /v1/articles/:id/report", () => {
	it("files a report that lands in the admin queue", async () => {
		const writer = await author();
		const reader = await makeUser();
		const article = await publishedArticle(writer, "Reported");
		await expectOk(await report(reader, article.article_id, "abuse"));

		const { queue } = await adminList();
		const row = queue.find((r) => r.article_id === article.article_id);
		expect(row?.reports.map((r) => r.reason)).toEqual(["abuse"]);
	});

	it("refuses a draft, the author's own article, and an unknown reason", async () => {
		const writer = await author();
		const reader = await makeUser();
		const { article: draft } = await writtenArticle(writer, "Draft");
		await expectErrorCode(await report(reader, draft.article_id), {
			status: 404,
			code: "NOT_FOUND",
		});
		const article = await publishedArticle(writer, "Own");
		await expectErrorCode(await report(writer, article.article_id), {
			status: 409,
			code: "OWN_ARTICLE",
		});
		await expectErrorCode(await report(reader, article.article_id, "boring"), {
			status: 400,
			code: "INVALID_BODY",
		});
	});

	it("holds a reporter to the hourly ceiling", async () => {
		const reader = await makeUser();
		for (let i = 0; i < PER_USER_ARTICLE_REPORTS_PER_HOUR; i++) {
			await env.SHARE_DB.prepare(
				"INSERT INTO events (event_type, user_id) VALUES ('article_report', ?)",
			)
				.bind(reader.userId)
				.run();
		}
		const article = await publishedArticle(await author(), "Ceiling");
		await expectErrorCode(await report(reader, article.article_id), {
			status: 429,
			code: "RATE_LIMIT_ARTICLE_REPORT",
		});
	});
});

describe("POST /v1/admin/articles/:id/moderate", () => {
	it("takes an article down: gone for readers and author, images deleted, reports resolved", async () => {
		const writer = await author();
		const reader = await makeUser();
		const article = await publishedArticle(writer, "Taken down");
		await expectOk(await uploadArticleImage(writer, article.article_id));
		await expectOk(await report(reader, article.article_id));

		await expectOk(await moderate(article.article_id, "takedown"));

		await expectErrorCode(
			await request.get({ path: `/v1/articles/by-slug/${article.slug}` }),
			{
				status: 404,
				code: "NOT_FOUND",
			},
		);
		await expectErrorCode(
			await request.get({
				path: `/v1/articles/${article.article_id}`,
				as: writer,
			}),
			{ status: 404, code: "NOT_FOUND" },
		);
		await expectErrorCode(
			await request.get({
				path: `/v1/articles/${article.article_id}/export`,
				as: writer,
			}),
			{ status: 404, code: "NOT_FOUND" },
		);
		const mine = await expectOk<{ articles: { article_id: string }[] }>(
			await request.get({ path: "/v1/users/me/articles", as: writer }),
		);
		expect(mine.articles.some((g) => g.article_id === article.article_id)).toBe(
			false,
		);
		const listed = await env.SCREENSHOT_BUCKET.list({
			prefix: articleImagePrefix(article.article_id),
		});
		expect(listed.objects).toHaveLength(0);
		const { queue } = await adminList();
		expect(queue.some((r) => r.article_id === article.article_id)).toBe(false);
		// The author cannot delete it back into existence either.
		await expectErrorCode(
			await request.delete({
				path: `/v1/articles/${article.article_id}`,
				as: writer,
			}),
			{ status: 404, code: "NOT_FOUND" },
		);
	});

	it("stars a published article and refuses a draft", async () => {
		const writer = await author();
		const article = await publishedArticle(writer, "Starred");
		await expectOk(await moderate(article.article_id, "star"));
		const { featured } = await adminList();
		expect(featured.some((r) => r.article_id === article.article_id)).toBe(
			true,
		);

		const { article: draft } = await writtenArticle(writer, "Draft");
		await expectErrorCode(await moderate(draft.article_id, "star"), {
			status: 409,
			code: "ARTICLE_NOT_PUBLISHED",
		});

		await expectOk(await moderate(article.article_id, "unstar"));
		const after = await adminList();
		expect(
			after.featured.some((r) => r.article_id === article.article_id),
		).toBe(false);
	});

	it("resolves reports and keeps the article up", async () => {
		const writer = await author();
		const reader = await makeUser();
		const article = await publishedArticle(writer, "Dismissed");
		await expectOk(await report(reader, article.article_id));
		await expectOk(await moderate(article.article_id, "resolve_reports"));
		const { queue } = await adminList();
		expect(queue.some((r) => r.article_id === article.article_id)).toBe(false);
		await expectOk(
			await request.get({ path: `/v1/articles/by-slug/${article.slug}` }),
		);
	});

	it("404s to everyone but the site admin", async () => {
		const writer = await author();
		const article = await publishedArticle(writer, "Gate");
		await expectErrorCode(
			await moderate(article.article_id, "takedown", writer),
			{
				status: 404,
				code: "NOT_FOUND",
			},
		);
		await expectErrorCode(
			await request.get({ path: "/v1/admin/articles", as: writer }),
			{
				status: 404,
				code: "NOT_FOUND",
			},
		);
	});
});
