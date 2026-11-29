// The rules acceptance end to end (cloud/src/terms.ts): the accept endpoint,
// the field on /v1/auth/me, and re-acceptance when the rules text changes.
//
// A rules change is simulated by backdating an acceptance to before
// TERMS_EFFECTIVE_AT, which is what an acceptance of the previous text looks
// like once the constant moves.

import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { expectErrorCode, expectOk } from "../../helpers/assertions";
import { makeUser, type TestUser } from "../../helpers/builders";
import { seedGame } from "../../helpers/games";
import { postMultipart, request } from "../../helpers/requests";
import { screenshotForm } from "../../helpers/screenshot-image";

beforeAll(async () => {
	await applyD1Migrations(env.SHARE_DB, env.TEST_MIGRATIONS);
});

function accept(user: TestUser): Promise<Response> {
	return request.post({
		path: "/v1/users/me/terms",
		as: user,
		body: { accepted: true },
	});
}

// An acceptance of an earlier rules text: well before TERMS_EFFECTIVE_AT.
async function backdateAcceptance(user: TestUser): Promise<void> {
	await env.SHARE_DB.prepare(
		"UPDATE users SET terms_accepted_at = '2020-01-01 00:00:00' WHERE user_id = ?",
	)
		.bind(user.userId)
		.run();
}

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

describe("POST /v1/users/me/terms", () => {
	it("stamps the acceptance as an ISO instant and is idempotent", async () => {
		const user = await makeUser();
		const first = await expectOk<{ terms_accepted_at: string }>(
			await accept(user),
		);
		expect(first.terms_accepted_at).toMatch(ISO_INSTANT);
		// A second POST is not a second agreement: the original timestamp stands.
		const second = await expectOk<{ terms_accepted_at: string }>(
			await accept(user),
		);
		expect(second.terms_accepted_at).toBe(first.terms_accepted_at);
	});

	it("replaces an acceptance of an earlier rules text", async () => {
		const user = await makeUser();
		await expectOk(await accept(user));
		await backdateAcceptance(user);
		const renewed = await expectOk<{ terms_accepted_at: string }>(
			await accept(user),
		);
		expect(Date.parse(renewed.terms_accepted_at)).toBeGreaterThan(
			Date.parse("2020-01-02T00:00:00Z"),
		);
	});

	it("requires the affirmative and a session", async () => {
		const user = await makeUser();
		await expectErrorCode(
			await request.post({
				path: "/v1/users/me/terms",
				as: user,
				body: { accepted: false },
			}),
			{ status: 400, code: "INVALID_BODY" },
		);
		await expectErrorCode(await request.post({ path: "/v1/users/me/terms" }), {
			status: 401,
			code: "UNAUTHORIZED",
		});
	});
});

describe("GET /v1/auth/me terms_accepted_at", () => {
	it("is null before acceptance and an ISO instant after", async () => {
		// The account page reads it as an instant: the column holds D1's
		// datetime('now') text, which the Date parser would take for local time.
		const user = await makeUser();
		const before = await expectOk<{ terms_accepted_at: string | null }>(
			await request.get({ path: "/v1/auth/me", as: user }),
		);
		expect(before.terms_accepted_at).toBeNull();

		await expectOk(await accept(user));

		const after = await expectOk<{ terms_accepted_at: string | null }>(
			await request.get({ path: "/v1/auth/me", as: user }),
		);
		expect(after.terms_accepted_at).toMatch(ISO_INSTANT);
	});
});

describe("re-acceptance after a rules change", () => {
	it("refuses a screenshot upload until the current text is accepted", async () => {
		// No AI stub: the refusal comes before the classifier, so a request
		// that got past it would fail on the missing binding instead.
		const user = await makeUser();
		const gameId = await seedGame(user, { isPublic: true });
		await expectOk(await accept(user));
		await backdateAcceptance(user);

		await expectErrorCode(
			await postMultipart({
				path: `/v1/games/${gameId}/screenshots`,
				form: screenshotForm(),
				as: user,
			}),
			{ status: 403, code: "TERMS_NOT_ACCEPTED" },
		);
	});
});
