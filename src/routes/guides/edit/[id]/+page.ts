// The guide editor. Client-rendered: Tiptap needs the browser, and the load
// reads the author's own working copy, which is session-gated.
export const ssr = false;

import { error } from "@sveltejs/kit";
import { ApiError, cloudApi } from "$lib/api-cloud";
import { signInRequired } from "$lib/utils/load-errors";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ fetch, params, parent }) => {
	const { user } = await parent();
	if (!user) signInRequired("Sign in to edit this guide.");
	try {
		const { guide } = await cloudApi.getOwnGuide(params.id, { fetch });
		return {
			guide,
			// The layout's user, narrowed by the gate above, for the trail
			// through the author's profile.
			user,
			meta: {
				title: `Edit ${guide.title || "guide"} - Per-Ankh`,
				description: "Edit an Old World guide on Per-Ankh.",
			},
		};
	} catch (err) {
		if (err instanceof ApiError && err.status === 404) {
			throw error(404, "Guide not found");
		}
		throw err;
	}
};
