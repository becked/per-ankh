// The editor's address when an article was called a guide, for an author's
// bookmark or open tab.

import { redirect } from "@sveltejs/kit";
import { resolve } from "$app/paths";
import type { PageLoad } from "./$types";

export const load: PageLoad = ({ params, url }) => {
	redirect(
		308,
		`${resolve("/articles/edit/[id]", { id: params.id })}${url.search}`,
	);
};
