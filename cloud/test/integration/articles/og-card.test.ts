// GET /v1/articles/:id/card.png — the article's link-preview image.
//
// The game card's route for an article (og-card/handler.ts), so what
// integration/games/og-card.test.ts pins about the shared half — the
// redirect for a stray query string, the spoofed-crawler case — is not
// repeated here. This file pins what is the article's own: that it renders, which
// articles have a card, and that its URL is versioned by the `published_at` the
// article page builds its og:image from.

import { applyD1Migrations, env, SELF } from "cloudflare:test";
import { nanoid } from "nanoid";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectErrorCode, expectOk } from "../../helpers/assertions";
import { countCardViews, pngSize } from "../../helpers/og-card";
import { request } from "../../helpers/requests";
import {
	author,
	installClefStub,
	publishedArticle,
	writtenArticle,
	type OwnerArticle,
} from "./helpers";
import { CARD_HEIGHT, CARD_WIDTH } from "../../../../src/lib/og-card";

beforeAll(async () => {
	await applyD1Migrations(env.SHARE_DB, env.TEST_MIGRATIONS);
});

beforeEach(() => {
	installClefStub();
});

// The URL the Worker considers canonical, asked of the Worker rather than
// rebuilt here, as the game card's test does: any other query string
// redirects, so the bare path is the cheapest way to be told.
async function canonicalPath(articleId: string): Promise<string> {
	const res = await SELF.fetch(
		`http://test/v1/articles/${articleId}/card.png`,
		{
			redirect: "manual",
		},
	);
	expect(res.status).toBe(302);
	const url = new URL(res.headers.get("Location")!);
	return `${url.pathname}${url.search}`;
}

async function publicArticle(
	article: OwnerArticle,
): Promise<{ published_at: string }> {
	const { article: read } = await expectOk<{
		article: { published_at: string };
	}>(await request.get({ path: `/v1/articles/by-slug/${article.slug}` }));
	return read;
}

describe("GET /v1/articles/:id/card.png", () => {
	it("renders the PNG at the size the meta tags declare, shared-cacheable", async () => {
		const article = await publishedArticle(await author(), "Card fixture");
		const res = await request.get({
			path: await canonicalPath(article.article_id),
		});
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toBe("image/png");
		expect(pngSize(new Uint8Array(await res.arrayBuffer()))).toEqual({
			width: CARD_WIDTH,
			height: CARD_HEIGHT,
		});
		// The game card's directive, and for the same reason: the edge half is
		// how long a taken-down article's card can still be served.
		expect(res.headers.get("Cache-Control")).toBe(
			"public, max-age=31536000, s-maxage=86400",
		);
		expect(res.headers.get("X-Request-Id")).toBeNull();
	});

	it("is versioned by the published_at the article page reads", async () => {
		// The page builds its og:image from GET /v1/articles/by-slug/:slug, so a
		// `v` in any other format would send every unfurl through a redirect.
		const article = await publishedArticle(await author());
		const url = new URL(
			`http://test${await canonicalPath(article.article_id)}`,
		);
		expect(url.searchParams.get("v")).toBe(
			(await publicArticle(article)).published_at,
		);
		expect(url.searchParams.get("c")).toMatch(/^\d+$/);
	});

	it("redirects the URL of an earlier publish to the current one", async () => {
		const article = await publishedArticle(await author());
		const res = await SELF.fetch(
			`http://test/v1/articles/${article.article_id}/card.png?v=2026-01-01T00%3A00%3A00.000Z&c=1`,
			{ redirect: "manual" },
		);
		expect(res.status).toBe(302);
		expect(res.headers.get("Location")).toBe(
			`http://test${await canonicalPath(article.article_id)}`,
		);
	});

	it("404s a draft, a taken-down article and an unknown id", async () => {
		const user = await author();
		const { article: draft } = await writtenArticle(user, "Never published");
		const takenDown = await publishedArticle(user, "Taken down");
		await env.SHARE_DB.prepare(
			"UPDATE articles SET taken_down_at = datetime('now') WHERE article_id = ?",
		)
			.bind(takenDown.article_id)
			.run();
		for (const id of [draft.article_id, takenDown.article_id, nanoid(21)]) {
			await expectErrorCode(
				await request.get({ path: `/v1/articles/${id}/card.png` }),
				{ status: 404, code: "NOT_FOUND" },
			);
		}
		// The author is no exception: the URL is fetched by whoever holds it.
		await expectErrorCode(
			await request.get({
				path: `/v1/articles/${draft.article_id}/card.png`,
				as: user,
			}),
			{ status: 404, code: "NOT_FOUND" },
		);
	});

	it("charges the game card's og_card_view budget", async () => {
		const article = await publishedArticle(await author());
		const path = await canonicalPath(article.article_id);
		const before = await countCardViews();
		await request.get({ path });
		expect(await countCardViews()).toBe(before + 1);
	});
});
