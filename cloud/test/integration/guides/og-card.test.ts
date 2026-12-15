// GET /v1/guides/:id/card.png — the guide's link-preview image.
//
// The game card's route for a guide (og-card/handler.ts), so what
// integration/games/og-card.test.ts pins about the shared half — the
// redirect for a stray query string, the spoofed-crawler case — is not
// repeated here. This file pins what is the guide's own: that it renders, which
// guides have a card, and that its URL is versioned by the `published_at` the
// guide page builds its og:image from.

import { applyD1Migrations, env, SELF } from "cloudflare:test";
import { nanoid } from "nanoid";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectErrorCode, expectOk } from "../../helpers/assertions";
import { countCardViews, pngSize } from "../../helpers/og-card";
import { request } from "../../helpers/requests";
import {
	author,
	installClefStub,
	publishedGuide,
	writtenGuide,
	type OwnerGuide,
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
async function canonicalPath(guideId: string): Promise<string> {
	const res = await SELF.fetch(`http://test/v1/guides/${guideId}/card.png`, {
		redirect: "manual",
	});
	expect(res.status).toBe(302);
	const url = new URL(res.headers.get("Location")!);
	return `${url.pathname}${url.search}`;
}

async function publicGuide(
	guide: OwnerGuide,
): Promise<{ published_at: string }> {
	const { guide: read } = await expectOk<{
		guide: { published_at: string };
	}>(await request.get({ path: `/v1/guides/by-slug/${guide.slug}` }));
	return read;
}

describe("GET /v1/guides/:id/card.png", () => {
	it("renders the PNG at the size the meta tags declare, shared-cacheable", async () => {
		const guide = await publishedGuide(await author(), "Card fixture");
		const res = await request.get({
			path: await canonicalPath(guide.guide_id),
		});
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toBe("image/png");
		expect(pngSize(new Uint8Array(await res.arrayBuffer()))).toEqual({
			width: CARD_WIDTH,
			height: CARD_HEIGHT,
		});
		// The game card's directive, and for the same reason: the edge half is
		// how long a taken-down guide's card can still be served.
		expect(res.headers.get("Cache-Control")).toBe(
			"public, max-age=31536000, s-maxage=86400",
		);
		expect(res.headers.get("X-Request-Id")).toBeNull();
	});

	it("is versioned by the published_at the guide page reads", async () => {
		// The page builds its og:image from GET /v1/guides/by-slug/:slug, so a
		// `v` in any other format would send every unfurl through a redirect.
		const guide = await publishedGuide(await author());
		const url = new URL(`http://test${await canonicalPath(guide.guide_id)}`);
		expect(url.searchParams.get("v")).toBe(
			(await publicGuide(guide)).published_at,
		);
		expect(url.searchParams.get("c")).toMatch(/^\d+$/);
	});

	it("redirects the URL of an earlier publish to the current one", async () => {
		const guide = await publishedGuide(await author());
		const res = await SELF.fetch(
			`http://test/v1/guides/${guide.guide_id}/card.png?v=2026-01-01T00%3A00%3A00.000Z&c=1`,
			{ redirect: "manual" },
		);
		expect(res.status).toBe(302);
		expect(res.headers.get("Location")).toBe(
			`http://test${await canonicalPath(guide.guide_id)}`,
		);
	});

	it("404s a draft, a taken-down guide and an unknown id", async () => {
		const user = await author();
		const { guide: draft } = await writtenGuide(user, "Never published");
		const takenDown = await publishedGuide(user, "Taken down");
		await env.SHARE_DB.prepare(
			"UPDATE guides SET taken_down_at = datetime('now') WHERE guide_id = ?",
		)
			.bind(takenDown.guide_id)
			.run();
		for (const id of [draft.guide_id, takenDown.guide_id, nanoid(21)]) {
			await expectErrorCode(
				await request.get({ path: `/v1/guides/${id}/card.png` }),
				{ status: 404, code: "NOT_FOUND" },
			);
		}
		// The author is no exception: the URL is fetched by whoever holds it.
		await expectErrorCode(
			await request.get({
				path: `/v1/guides/${draft.guide_id}/card.png`,
				as: user,
			}),
			{ status: 404, code: "NOT_FOUND" },
		);
	});

	it("charges the game card's og_card_view budget", async () => {
		const guide = await publishedGuide(await author());
		const path = await canonicalPath(guide.guide_id);
		const before = await countCardViews();
		await request.get({ path });
		expect(await countCardViews()).toBe(before + 1);
	});
});
