// The article editor. Client-rendered: Tiptap needs the browser, and the load
// reads the author's own working copy, which is session-gated.
export const ssr = false;

import { error } from "@sveltejs/kit";
import { ApiError, cloudApi } from "$lib/api-cloud";
import { signInRequired } from "$lib/utils/load-errors";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ fetch, params, parent }) => {
	const { user } = await parent();
	if (!user) signInRequired("Sign in to edit this article.");
	try {
		const { article } = await cloudApi.getOwnArticle(params.id, { fetch });
		return {
			article,
			// The layout's user, narrowed by the gate above, for the link to
			// the author's Articles tab.
			user,
			meta: {
				title: `Edit ${article.title || "article"} - Per-Ankh`,
				description: "Edit an Old World article on Per-Ankh.",
			},
		};
	} catch (err) {
		if (err instanceof ApiError && err.status === 404) {
			throw error(404, "Article not found");
		}
		throw err;
	}
};
