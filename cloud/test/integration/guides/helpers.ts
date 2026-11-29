// Fixtures shared by the guide integration tests.
//
// env.AI is replaced per test with a stub that answers both requests a guide
// makes: the text gate on publish (state carries the guide) and the screenshot
// gate on an image upload (the body carries an image). The answers are set by
// the test; the decision is the production gate's.

import { env } from "cloudflare:test";
import { expectOk } from "../../helpers/assertions";
import type { TestUser } from "../../helpers/builders";
import { postMultipart, request } from "../../helpers/requests";
import { screenshotForm } from "../../helpers/screenshot-image";
import { SCORE_ID } from "../../../src/screenshots/clef";
import type { TextQuestionId } from "../../../src/guides/clef";
import type { GuideDoc } from "../../../../src/lib/guides/content";

export interface ClefCall {
	model: string;
	body: {
		model?: string;
		state?: unknown;
		questions?: Record<string, unknown>;
		images?: unknown[];
	};
}

// Passes the placeholder thresholds in cloud/src/guides/clef.ts with room to
// spare on every question.
export const CLEAN_TEXT: Record<TextQuestionId, number> = {
	is_about_old_world: 0.9,
	contains_profanity: 0.02,
	contains_abuse: 0.02,
	contains_sexual_content: 0.01,
	is_advertising: 0.03,
};

// A clean accept under the shipped screenshot bands.
export const CLEAN_IMAGE: Record<string, number> = {
	is_old_world: 0.8,
	contains_nsfw: 0.02,
	contains_gore: 0.03,
	is_a_photograph: 0.03,
};

export interface ClefStub {
	calls: ClefCall[];
	text: Record<TextQuestionId, number>;
	image: Record<string, number>;
	fail: boolean;
}

function nouls(values: Record<string, number>): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(values).map(([id, noul]) => [id, { type: "noul", noul }]),
	);
}

export function installClefStub(): ClefStub {
	const stub: ClefStub = {
		calls: [],
		text: { ...CLEAN_TEXT },
		image: { ...CLEAN_IMAGE },
		fail: false,
	};
	(env as unknown as { AI: unknown }).AI = {
		run: async (model: string, body: ClefCall["body"]) => {
			stub.calls.push({ model, body });
			if (stub.fail) throw new Error("clef unavailable");
			if (body.images) {
				return {
					model: "clef",
					answers: {
						...nouls(stub.image),
						[SCORE_ID]: {
							type: "score",
							score: 3.6,
							legend: {},
							probabilities: {
								"0": 0.01,
								"1": 0.02,
								"2": 0.07,
								"3": 0.3,
								"4": 0.6,
							},
							confidence: 0.9,
						},
					},
					usage: { input_tokens: 1742 },
				};
			}
			return {
				model: "clef",
				answers: nouls(stub.text),
				usage: { input_tokens: 812 },
			};
		},
	};
	return stub;
}

export async function acceptTerms(user: TestUser): Promise<void> {
	await expectOk(
		await request.post({
			path: "/v1/users/me/terms",
			as: user,
			body: { accepted: true },
		}),
	);
}

export interface OwnerGuide {
	guide_id: string;
	slug: string | null;
	title: string;
	rev: number;
	doc: GuideDoc;
	published: { title: string; published_at: string } | null;
	has_unpublished_changes: boolean;
}

export async function createGuide(
	user: TestUser,
	title = "",
): Promise<OwnerGuide> {
	const { guide } = await expectOk<{ guide: OwnerGuide }>(
		await request.post({ path: "/v1/guides", as: user, body: { title } }),
	);
	return guide;
}

export function saveGuide(
	user: TestUser,
	guideId: string,
	body: { title: string; doc: unknown; rev: number },
): Promise<Response> {
	return request.patch({ path: `/v1/guides/${guideId}`, as: user, body });
}

export function publishGuide(
	user: TestUser,
	guideId: string,
	rev: number,
): Promise<Response> {
	return request.post({
		path: `/v1/guides/${guideId}/publish`,
		as: user,
		body: { rev },
	});
}

export function uploadGuideImage(
	user: TestUser,
	guideId: string,
): Promise<Response> {
	return postMultipart({
		path: `/v1/guides/${guideId}/images`,
		form: screenshotForm(),
		as: user,
	});
}

export function paragraphDoc(...texts: string[]): GuideDoc {
	return {
		type: "doc",
		content: texts.map((text) => ({
			type: "paragraph" as const,
			content: [{ type: "text" as const, text }],
		})),
	};
}

// A draft with text, saved, ready to publish. Returns the revision to publish.
export async function writtenGuide(
	user: TestUser,
	title = "Opening with Rome",
	...texts: string[]
): Promise<{ guide: OwnerGuide; rev: number }> {
	const guide = await createGuide(user, title);
	const { rev } = await expectOk<{ rev: number }>(
		await saveGuide(user, guide.guide_id, {
			title,
			doc: paragraphDoc(
				...(texts.length > 0 ? texts : ["Settle on the river."]),
			),
			rev: guide.rev,
		}),
	);
	return { guide, rev };
}

// A user who has accepted the terms and published one guide.
export async function publishedGuide(
	user: TestUser,
	title = "Opening with Rome",
): Promise<OwnerGuide> {
	const { guide, rev } = await writtenGuide(user, title);
	const { guide: published } = await expectOk<{ guide: OwnerGuide }>(
		await publishGuide(user, guide.guide_id, rev),
	);
	return published;
}
