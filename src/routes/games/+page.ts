// /games — every public game, searched, filtered and sorted, 20 to a page,
// with a switch to the viewer's own. Open to everyone, signed in or out. Above
// the list, a band shows the featured tournament's latest game.
//
// The search, the filters, the sort, the switch and the page number are all
// in the URL, so a view is linkable. Only a move to another page adds a
// history entry; the other controls replace the current one. The page
// reads them through parseGamesQuery, so the list this load fetches and the
// controls the page draws are one decision.
import { redirect } from "@sveltejs/kit";
import { cloudApi } from "$lib/api-cloud";
import { FEATURED_TOURNAMENT_SLUG } from "$lib/tournament/featured";
import { rethrowRateLimit } from "$lib/utils/load-errors";
import { gamesPageHref, parseGamesQuery } from "./games-query";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ fetch, parent, url }) => {
	const { user } = await parent();
	const query = parseGamesQuery(url.searchParams, user !== null);

	const [list, featured] = await Promise.all([
		cloudApi.browseGames({ fetch, ...query }).catch((err: unknown) => {
			// The list is the page, so a spent budget is the page's answer, as on
			// /players. Without this the ApiError renders a 500.
			rethrowRateLimit(err);
			throw err;
		}),
		// Best-effort, like home's featured panel: the band is absent when the
		// read fails, as it is when the tournament has no game to show. The
		// load reads every control's parameter, so each control change runs
		// it again and reads the band again too. That costs one
		// tournament_view slot and the endpoint's D1 reads a change.
		cloudApi
			.getTournamentLatestGame(FEATURED_TOURNAMENT_SLUG, { fetch })
			.then((res) => res.latest)
			.catch(() => null),
	]);

	// A page past the last one, such as an old link to a list that has since
	// shrunk, goes to the last page, so the list, the page links and the URL
	// agree.
	const lastPage = Math.max(1, Math.ceil(list.total / list.page_size));
	if (query.page > lastPage) {
		throw redirect(307, gamesPageHref(url.searchParams, lastPage));
	}

	return {
		query,
		games: list.games,
		total: list.total,
		pageSize: list.page_size,
		featured,
		meta: {
			title: "Games - Per-Ankh",
			description: "Every public Old World game on Per-Ankh.",
		},
	};
};
