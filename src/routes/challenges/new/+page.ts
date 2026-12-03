// The create page parses the turn-1 save in a Web Worker, so it's client-only
// like /upload. Session-gated: anonymous visitors get the sign-in card.
import { signInRequired } from "$lib/utils/load-errors";
import type { PageLoad } from "./$types";

export const ssr = false;

export const load: PageLoad = async ({ parent }) => {
	const { user } = await parent();
	if (!user) signInRequired("Sign in to create a challenge.");
	return {
		meta: {
			title: "New challenge - Per-Ankh",
			description: "Turn a turn-1 save into a challenge map.",
		},
	};
};
