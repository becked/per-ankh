import { error } from "@sveltejs/kit";
import { ApiError, cloudApi, articleCardImageUrl } from "$lib/api-cloud";
import { articleExcerpt } from "$lib/articles/flatten";
import { CARD_HEIGHT, CARD_WIDTH } from "$lib/og-card";
import type { PageLoad } from "./$types";

// A published article, server-rendered so a shared link unfurls with its own
// card: the Worker's drawing of its title and opening text
// (cloud/src/og-card/), versioned on `published_at` so a republish
// is a new URL. Public and edge-cached, except for the author's own read.
const DESCRIPTION_CHARS = 200;

export const load: PageLoad = async ({ fetch, params }) => {
	try {
		const article = await cloudApi.getPublicArticle(params.slug, { fetch });
		const excerpt = articleExcerpt(article.doc, DESCRIPTION_CHARS);
		return {
			article,
			meta: {
				title: `${article.title} - Per-Ankh`,
				description: excerpt || "An Old World article on Per-Ankh.",
				image: {
					url: articleCardImageUrl(article.article_id, article.published_at),
					width: CARD_WIDTH,
					height: CARD_HEIGHT,
					alt: excerpt ? `${article.title}: ${excerpt}` : article.title,
				},
				// The card draws the title and the excerpt itself.
				twitterCard: "photo" as const,
			},
		};
	} catch (err) {
		if (err instanceof ApiError && err.status === 404) {
			throw error(404, "Article not found");
		}
		throw err;
	}
};
