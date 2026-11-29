// The guide editor. Client-rendered: Tiptap needs the browser, and the load
// reads the author's own working copy, which is session-gated.
export const ssr = false;

import { error, redirect } from "@sveltejs/kit";
import { ApiError, cloudApi } from "$lib/api-cloud";
import { loginBounce } from "$lib/utils/safe-next";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ fetch, params, parent, url }) => {
	const { user } = await parent();
	if (!user) throw redirect(303, loginBounce(url));
	try {
		const { guide } = await cloudApi.getOwnGuide(params.id, { fetch });
		return {
			guide,
			// The layout's user, narrowed by the redirect above, for the trail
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
