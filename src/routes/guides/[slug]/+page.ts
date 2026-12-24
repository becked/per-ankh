// The address an article had when it was called a guide. A published slug is
// permanent, so links to this one stay in circulation.

import { redirect } from "@sveltejs/kit";
import { resolve } from "$app/paths";
import type { PageLoad } from "./$types";

export const load: PageLoad = ({ params, url }) => {
	redirect(
		308,
		`${resolve("/articles/[slug]", { slug: params.slug })}${url.search}`,
	);
};
