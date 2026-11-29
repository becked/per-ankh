import { error } from "@sveltejs/kit";
import { ApiError, cloudApi } from "$lib/api-cloud";
import { guideExcerpt } from "$lib/guides/flatten";
import type { PageLoad } from "./$types";

// A published guide, server-rendered so a shared link unfurls with its title
// and opening text. Public and edge-cached, except for the author's own read.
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
			},
		};
	} catch (err) {
		if (err instanceof ApiError && err.status === 404) {
			throw error(404, "Guide not found");
		}
		throw err;
	}
};
