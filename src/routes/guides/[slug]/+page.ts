import { error } from "@sveltejs/kit";
import { ApiError, cloudApi } from "$lib/api-cloud";
import { flattenGuide } from "$lib/guides/flatten";
import type { PageLoad } from "./$types";

// A published guide, server-rendered so a shared link unfurls with its title
// and opening text. Public: the read is viewer-independent and edge-cached.
const DESCRIPTION_CHARS = 200;

export const load: PageLoad = async ({ fetch, params }) => {
	try {
		const guide = await cloudApi.getPublicGuide(params.slug, { fetch });
		const body = flattenGuide("", guide.doc).replace(/\s+/g, " ").trim();
		return {
			guide,
			meta: {
				title: `${guide.title} - Per-Ankh`,
				description:
					body.length > DESCRIPTION_CHARS
						? `${body.slice(0, DESCRIPTION_CHARS).trimEnd()}…`
						: body || "An Old World guide on Per-Ankh.",
			},
		};
	} catch (err) {
		if (err instanceof ApiError && err.status === 404) {
			throw error(404, "Guide not found");
		}
		throw err;
	}
};
