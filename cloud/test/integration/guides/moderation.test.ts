// Guide moderation after publication (issue #401): reports, the admin queue,
// takedown and the home panel's star.

import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectErrorCode, expectOk } from "../../helpers/assertions";
import { makeSiteAdmin, makeUser, type TestUser } from "../../helpers/builders";
import { request } from "../../helpers/requests";
import {
	author,
	installClefStub,
	publishedGuide,
	uploadGuideImage,
	writtenGuide,
} from "./helpers";
import { PER_USER_GUIDE_REPORTS_PER_HOUR } from "../../../src/guides/moderation";
import { guideImagePrefix } from "../../../../src/lib/guides/public-urls";

let admin: TestUser;
beforeAll(async () => {
	await applyD1Migrations(env.SHARE_DB, env.TEST_MIGRATIONS);
	admin = await makeSiteAdmin();
});

beforeEach(() => {
	installClefStub();
});

function report(user: TestUser, guideId: string, reason = "profanity") {
	return request.post({
		path: `/v1/guides/${guideId}/report`,
		as: user,
		body: { reason },
	});
}

function moderate(guideId: string, action: string, as: TestUser = admin) {
	return request.post({
		path: `/v1/admin/guides/${guideId}/moderate`,
		as,
		body: { action },
	});
}

interface QueueRow {
	guide_id: string;
	featured: boolean;
	reports: { reason: string }[];
}

async function adminList(): Promise<{
	queue: QueueRow[];
	featured: QueueRow[];
}> {
	return expectOk(await request.get({ path: "/v1/admin/guides", as: admin }));
}

describe("POST /v1/guides/:id/report", () => {
	it("files a report that lands in the admin queue", async () => {
		const writer = await author();
		const reader = await makeUser();
		const guide = await publishedGuide(writer, "Reported");
		await expectOk(await report(reader, guide.guide_id, "abuse"));

		const { queue } = await adminList();
		const row = queue.find((r) => r.guide_id === guide.guide_id);
		expect(row?.reports.map((r) => r.reason)).toEqual(["abuse"]);
	});

	it("refuses a draft, the author's own guide, and an unknown reason", async () => {
		const writer = await author();
		const reader = await makeUser();
		const { guide: draft } = await writtenGuide(writer, "Draft");
		await expectErrorCode(await report(reader, draft.guide_id), {
			status: 404,
			code: "NOT_FOUND",
		});
		const guide = await publishedGuide(writer, "Own");
		await expectErrorCode(await report(writer, guide.guide_id), {
			status: 409,
			code: "OWN_GUIDE",
		});
		await expectErrorCode(await report(reader, guide.guide_id, "boring"), {
			status: 400,
			code: "INVALID_BODY",
		});
	});

	it("holds a reporter to the hourly ceiling", async () => {
		const reader = await makeUser();
		for (let i = 0; i < PER_USER_GUIDE_REPORTS_PER_HOUR; i++) {
			await env.SHARE_DB.prepare(
				"INSERT INTO events (event_type, user_id) VALUES ('guide_report', ?)",
			)
				.bind(reader.userId)
				.run();
		}
		const guide = await publishedGuide(await author(), "Ceiling");
		await expectErrorCode(await report(reader, guide.guide_id), {
			status: 429,
			code: "RATE_LIMIT_GUIDE_REPORT",
		});
	});
});

describe("POST /v1/admin/guides/:id/moderate", () => {
	it("takes a guide down: gone for readers and author, images deleted, reports resolved", async () => {
		const writer = await author();
		const reader = await makeUser();
		const guide = await publishedGuide(writer, "Taken down");
		await expectOk(await uploadGuideImage(writer, guide.guide_id));
		await expectOk(await report(reader, guide.guide_id));

		await expectOk(await moderate(guide.guide_id, "takedown"));

		await expectErrorCode(
			await request.get({ path: `/v1/guides/by-slug/${guide.slug}` }),
			{
				status: 404,
				code: "NOT_FOUND",
			},
		);
		await expectErrorCode(
			await request.get({ path: `/v1/guides/${guide.guide_id}`, as: writer }),
			{ status: 404, code: "NOT_FOUND" },
		);
		await expectErrorCode(
			await request.get({
				path: `/v1/guides/${guide.guide_id}/export`,
				as: writer,
			}),
			{ status: 404, code: "NOT_FOUND" },
		);
		const mine = await expectOk<{ guides: { guide_id: string }[] }>(
			await request.get({ path: "/v1/users/me/guides", as: writer }),
		);
		expect(mine.guides.some((g) => g.guide_id === guide.guide_id)).toBe(false);
		const listed = await env.SCREENSHOT_BUCKET.list({
			prefix: guideImagePrefix(guide.guide_id),
		});
		expect(listed.objects).toHaveLength(0);
		const { queue } = await adminList();
		expect(queue.some((r) => r.guide_id === guide.guide_id)).toBe(false);
		// The author cannot delete it back into existence either.
		await expectErrorCode(
			await request.delete({
				path: `/v1/guides/${guide.guide_id}`,
				as: writer,
			}),
			{ status: 404, code: "NOT_FOUND" },
		);
	});

	it("stars a published guide and refuses a draft", async () => {
		const writer = await author();
		const guide = await publishedGuide(writer, "Starred");
		await expectOk(await moderate(guide.guide_id, "star"));
		const { featured } = await adminList();
		expect(featured.some((r) => r.guide_id === guide.guide_id)).toBe(true);

		const { guide: draft } = await writtenGuide(writer, "Draft");
		await expectErrorCode(await moderate(draft.guide_id, "star"), {
			status: 409,
			code: "GUIDE_NOT_PUBLISHED",
		});

		await expectOk(await moderate(guide.guide_id, "unstar"));
		const after = await adminList();
		expect(after.featured.some((r) => r.guide_id === guide.guide_id)).toBe(
			false,
		);
	});

	it("resolves reports and keeps the guide up", async () => {
		const writer = await author();
		const reader = await makeUser();
		const guide = await publishedGuide(writer, "Dismissed");
		await expectOk(await report(reader, guide.guide_id));
		await expectOk(await moderate(guide.guide_id, "resolve_reports"));
		const { queue } = await adminList();
		expect(queue.some((r) => r.guide_id === guide.guide_id)).toBe(false);
		await expectOk(
			await request.get({ path: `/v1/guides/by-slug/${guide.slug}` }),
		);
	});

	it("404s to everyone but the site admin", async () => {
		const writer = await author();
		const guide = await publishedGuide(writer, "Gate");
		await expectErrorCode(await moderate(guide.guide_id, "takedown", writer), {
			status: 404,
			code: "NOT_FOUND",
		});
		await expectErrorCode(
			await request.get({ path: "/v1/admin/guides", as: writer }),
			{
				status: 404,
				code: "NOT_FOUND",
			},
		);
	});
});
