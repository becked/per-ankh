import { redirect } from "@sveltejs/kit";
import { cloudApi } from "$lib/api-cloud";
import { loginBounce } from "$lib/utils/safe-next";
import type { PageLoad } from "./$types";

// The signed-in author's guides, drafts and published, and the way into a new
// one.
export const load: PageLoad = async ({ fetch, parent, url }) => {
	const { user } = await parent();
	if (!user) throw redirect(303, loginBounce(url));
	const guides = await cloudApi.getMyGuides({ fetch });
	return {
		guides,
		meta: {
			title: "Your guides - Per-Ankh",
			description: "Write and publish Old World guides on Per-Ankh.",
		},
	};
};
