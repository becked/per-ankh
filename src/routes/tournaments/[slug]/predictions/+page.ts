import { cloudApi } from "$lib/api-cloud";
import { rethrowRateLimit } from "$lib/utils/load-errors";
import type { PageLoad } from "./$types";

// Championship predictions view. The predictions read carries only ids and
// counts; the players behind them come from the bracket the [slug] layout
// already loads, so this page adds the one read.
export const load: PageLoad = async ({ params, parent, fetch }) => {
	// Fired before `await parent()` so it joins the layout's wave, the stats
	// page's idiom: the read takes the slug `params` already carries. The no-op
	// `.catch` keeps a `parent()` throw (a dead or setup-hidden slug, which must
	// answer with the layout's 404) from leaving this one rejecting unhandled.
	const predictionsPromise = cloudApi.getTournamentPredictions(params.slug, {
		fetch,
	});
	predictionsPromise.catch(() => {});

	const { tournament } = await parent();
	try {
		const predictions = await predictionsPromise;
		return {
			predictions,
			meta: {
				title: `${tournament.name} · Predictions - Per-Ankh`,
				description: `Championship predictions and leaderboard for ${tournament.name} on Per-Ankh.`,
			},
		};
	} catch (err) {
		// Same per-IP tournament_view budget as the layout's read: a spent
		// budget is a 429, not a 500.
		rethrowRateLimit(err);
		throw err;
	}
};
