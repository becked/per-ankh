import { error } from "@sveltejs/kit";
import { ApiError, cloudApi } from "$lib/api-cloud";
import { rethrowRateLimit } from "$lib/utils/load-errors";
import type { LayoutLoad } from "./$types";

// Shared tournament data for every page under /tournaments/[slug] (the overview
// and the schedule view both need the tournament, standings, bracket, and match
// list). Loaded once here so child pages don't refetch; each page contributes
// only its own page meta. SvelteKit merges this layout data into page data.
export const load: LayoutLoad = async ({ params, fetch }) => {
	// Public — shared tournament URLs render for anonymous visitors.
	//
	// One read, the page read: the Worker returns the detail, standings, bracket
	// and match list together, so the session, the rate-limit count and the
	// tournament row are resolved once per page rather than once per part
	// (issue #364). Bracket is empty until championship phase; that's fine, the
	// component renders a placeholder.
	//
	// A spent per-IP tournament_view budget rethrows as a 429, and a 404 lands
	// on the not-found page — the honest answer both for a missing tournament
	// and for one hidden during setup.
	try {
		const { tournament, standings, bracket, matches } =
			await cloudApi.getTournamentPage(params.slug, { fetch });

		return { tournament, standings, bracket, matches };
	} catch (err) {
		rethrowRateLimit(err);
		if (err instanceof ApiError && err.status === 404) {
			throw error(404, "Tournament not found");
		}
		throw err;
	}
};
