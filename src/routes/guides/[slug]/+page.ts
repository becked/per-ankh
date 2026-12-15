import { error } from "@sveltejs/kit";
import { ApiError, cloudApi, guideCardImageUrl } from "$lib/api-cloud";
import { guideExcerpt } from "$lib/guides/flatten";
import { CARD_HEIGHT, CARD_WIDTH } from "$lib/og-card";
import type { PageLoad } from "./$types";

// A published guide, server-rendered so a shared link unfurls with its title,
// its opening text and its own card: the Worker's render of the home panel's
// guide card (cloud/src/og-card/), versioned on `published_at` so a republish
// is a new URL. Public and edge-cached, except for the author's own read.
const DESCRIPTION_CHARS = 200;

export const load: PageLoad = async ({ fetch, params }) => {
	try {
		const guide = await cloudApi.getPublicGuide(params.slug, { fetch });
		return {
			guide,
			meta: {
				title: `${guide.title} - Per-Ankh`,
				description:
					guideExcerpt(guide.doc, DESCRIPTION_CHARS) ||
					"An Old World guide on Per-Ankh.",
				image: {
					url: guideCardImageUrl(guide.guide_id, guide.published_at),
					width: CARD_WIDTH,
					height: CARD_HEIGHT,
				},
			},
		};
	} catch (err) {
		if (err instanceof ApiError && err.status === 404) {
			throw error(404, "Guide not found");
		}
		throw err;
	}
};
