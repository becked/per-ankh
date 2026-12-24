// The `guides` paths, served for one release after the rename (issue #522).

import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectOk } from "../../helpers/assertions";
import { request } from "../../helpers/requests";
import {
	author,
	installClefStub,
	paragraphDoc,
	publishArticle,
	writtenArticle,
} from "./helpers";

beforeAll(async () => {
	await applyD1Migrations(env.SHARE_DB, env.TEST_MIGRATIONS);
});

beforeEach(() => {
	installClefStub();
});

describe("the guides paths", () => {
	it("save a draft from an editor on the old build", async () => {
		const user = await author();
		const { article, rev } = await writtenArticle(user);
		const saved = await expectOk<{ rev: number }>(
			await request.patch({
				path: `/v1/guides/${article.article_id}`,
				as: user,
				body: { title: "Rome", doc: paragraphDoc("Later text."), rev },
			}),
		);
		expect(saved.rev).toBeGreaterThan(rev);
	});

	it("answer with the keys the old build reads, and leave the text alone", async () => {
		const user = await author();
		const text = 'The key "article_id": is in this text.';
		const { article, rev } = await writtenArticle(user, "Rome", text);
		await expectOk(await publishArticle(user, article.article_id, rev));

		const { guides } = await expectOk<{ guides: { guide_id: string }[] }>(
			await request.get({ path: "/v1/guides" }),
		);
		expect(guides.map((g) => g.guide_id)).toContain(article.article_id);

		const { guide } = await expectOk<{
			guide: { guide_id: string; doc: unknown };
		}>(
			await request.get({ path: `/v1/guides/${article.article_id}`, as: user }),
		);
		expect(guide.guide_id).toBe(article.article_id);
		expect(guide.doc).toEqual(paragraphDoc(text));

		for (const path of [
			"/v1/users/me/guides",
			`/v1/users/${user.userId}/guides`,
		]) {
			const list = await expectOk<{ guides: { guide_id: string }[] }>(
				await request.get({ path, as: user }),
			);
			expect(
				list.guides.map((g) => g.guide_id),
				path,
			).toEqual([article.article_id]);
		}
	});

	it("leave the profile sending the flag the old build reads", async () => {
		const user = await author();
		const flag = async (): Promise<boolean> =>
			(
				await expectOk<{ has_guides: boolean }>(
					await request.get({ path: `/v1/users/${user.userId}` }),
				)
			).has_guides;
		expect(await flag()).toBe(false);
		const { article, rev } = await writtenArticle(user);
		await expectOk(await publishArticle(user, article.article_id, rev));
		expect(await flag()).toBe(true);
	});

	it("do not match a longer path", async () => {
		expect((await request.get({ path: "/v1/guidesx" })).status).toBe(404);
	});
});
