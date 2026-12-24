// Fixtures for an integration test that creates articles through the API.
//
// env.AI is replaced per test with a stub that answers both requests an article
// makes: the text gate on publish (state carries the article) and the screenshot
// gate on an image upload (the body carries an image). The answers are set by
// the test; the decision is the production gate's.

import { env } from "cloudflare:test";
import { expectOk } from "../../helpers/assertions";
import { acceptTerms, makeUser, type TestUser } from "../../helpers/builders";
import {
	CLEAN_IMAGE,
	clefImageResponse,
	noulAnswers,
} from "../../helpers/clef";
import { postMultipart, request } from "../../helpers/requests";
import { screenshotForm } from "../../helpers/screenshot-image";
import type { TextQuestionId } from "../../../src/articles/clef";
import type { ArticleDoc } from "../../../../src/lib/articles/content";

export interface ClefCall {
	model: string;
	body: {
		model?: string;
		state?: unknown;
		questions?: Record<string, unknown>;
		images?: unknown[];
	};
}

// Passes FAIL_AT in cloud/src/articles/clef.ts with room to spare on every
// question.
export const CLEAN_TEXT: Record<TextQuestionId, number> = {
	is_about_old_world: 0.9,
	contains_profanity: 0.02,
	contains_abuse: 0.02,
	contains_sexual_content: 0.01,
	is_advertising: 0.03,
};

export interface ClefStub {
	calls: ClefCall[];
	text: Record<TextQuestionId, number>;
	image: Record<string, number>;
	fail: boolean;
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
			if (body.images) return clefImageResponse(stub.image);
			return {
				model: "clef",
				answers: noulAnswers(stub.text),
				usage: { input_tokens: 812 },
			};
		},
	};
	return stub;
}

export interface OwnerArticle {
	article_id: string;
	slug: string | null;
	title: string;
	rev: number;
	doc: ArticleDoc;
	published: { title: string; published_at: string } | null;
	has_unpublished_changes: boolean;
}

// A user who has accepted the terms, which publish and image upload require.
export async function author(): Promise<TestUser> {
	const user = await makeUser();
	await acceptTerms(user);
	return user;
}

export async function createArticle(
	user: TestUser,
	title = "",
): Promise<OwnerArticle> {
	const { article } = await expectOk<{ article: OwnerArticle }>(
		await request.post({ path: "/v1/articles", as: user, body: { title } }),
	);
	return article;
}

export function saveArticle(
	user: TestUser,
	articleId: string,
	body: { title: string; doc: unknown; rev: number },
): Promise<Response> {
	return request.patch({ path: `/v1/articles/${articleId}`, as: user, body });
}

export function publishArticle(
	user: TestUser,
	articleId: string,
	rev: number,
): Promise<Response> {
	return request.post({
		path: `/v1/articles/${articleId}/publish`,
		as: user,
		body: { rev },
	});
}

export function uploadArticleImage(
	user: TestUser,
	articleId: string,
	bytes?: Uint8Array,
): Promise<Response> {
	return postMultipart({
		path: `/v1/articles/${articleId}/images`,
		form: screenshotForm({ bytes }),
		as: user,
	});
}

export function paragraphDoc(...texts: string[]): ArticleDoc {
	return {
		type: "doc",
		content: texts.map((text) => ({
			type: "paragraph" as const,
			content: [{ type: "text" as const, text }],
		})),
	};
}

// A draft with text, saved, ready to publish. Returns the revision to publish.
export async function writtenArticle(
	user: TestUser,
	title = "Opening with Rome",
	...texts: string[]
): Promise<{ article: OwnerArticle; rev: number }> {
	const article = await createArticle(user, title);
	const { rev } = await expectOk<{ rev: number }>(
		await saveArticle(user, article.article_id, {
			title,
			doc: paragraphDoc(
				...(texts.length > 0 ? texts : ["Settle on the river."]),
			),
			rev: article.rev,
		}),
	);
	return { article, rev };
}

// A user who has accepted the terms and published one article.
export async function publishedArticle(
	user: TestUser,
	title = "Opening with Rome",
): Promise<OwnerArticle> {
	const { article, rev } = await writtenArticle(user, title);
	const { article: published } = await expectOk<{ article: OwnerArticle }>(
		await publishArticle(user, article.article_id, rev),
	);
	return published;
}
