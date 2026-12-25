// Home, served to everyone. The pitch leads. Below it, a signed-in viewer gets
// their own next match and latest save, and a signed-out one the tournament.
import { redirect } from "@sveltejs/kit";
import { cloudApi } from "$lib/api-cloud";
import type {
	BracketResponse,
	HomeArticle,
	PlayedGamesRow,
	StandingsResponse,
	TournamentDetail,
	TournamentMatch,
	TournamentVideo,
	UserMe,
} from "$lib/api-cloud";
import { buildFeed } from "$lib/home/feed";
import { FEATURED_TOURNAMENT_SLUG } from "$lib/tournament/featured";
import {
	openPredictions,
	type OpenPredictions,
} from "$lib/tournament/open-predictions";
import { cognomenName } from "$lib/utils/formatting";
import { rethrowRateLimit } from "$lib/utils/load-errors";
import { safeNext } from "$lib/utils/safe-next";
// Route → route, and the only such import in the repo: the season window and
// the cognomen ladder are /players' definitions, and home now reads the same
// two boards /players does. Imported rather than moved to $lib because nothing
// about them has stopped being /players' — and it introduces no
// $lib → src/routes edge, of which there are none: what crosses into
// $lib/home is plain props derived here.
import { RUNGS } from "./players/ladder";
import { allSeasons } from "./players/seasons";
import type { PageLoad } from "./$types";

// Players shown in the season standings panel. Enough to see the shape of the
// board without turning a home panel into /players.
const SEASON_STANDINGS_ROWS = 8;

const RECENT_GAMES = 6;
// Fewer signed in, where the viewer's own latest games sit above them.
const RECENT_GAMES_SIGNED_IN = 3;
const YOUR_LATEST_GAMES = 3;
const SUGGESTED_OPPONENTS = 2;

export interface FeaturedTournament {
	tournament: TournamentDetail;
	standings: StandingsResponse;
	bracket: BracketResponse;
	matches: TournamentMatch[];
}

// The featured tournament, its standings, its bracket and its match list.
//
// The page read, the one /tournaments/[slug]'s layout load makes: same URL, no
// parameter choosing parts, so home and the layout ask for the same response
// (issue #364). One read on the tournament_view budget — home is a spender of
// it, which is the exception cloud/src/tournament/limits.ts names. The bracket
// names the championship slots, which the standings don't list.
//
// The match list goes to the page whole, as the overview's
// TournamentUpNextPanel gets it: liveAndUpcoming keeps the pending matches
// through partitionSchedule, the one definition of what the schedule holds.
// The home page carries the page read's whole body in its server-rendered
// HTML, the bracket and every decided match included, because SvelteKit
// serializes a universal load's fetch responses rather than what the load
// returns. Issue #364 takes that cost for one URL shared with the layout.
//
// Best-effort. A tournament that 404s (renamed, deleted, not yet created) and a
// worker hiccup are the same answer here — its panels are absent and the
// layout closes up — so nothing is gained by distinguishing them.
async function loadFeaturedTournament(
	fetch: typeof globalThis.fetch,
): Promise<FeaturedTournament | null> {
	try {
		const { tournament, standings, bracket, matches } =
			await cloudApi.getTournamentPage(FEATURED_TOURNAMENT_SLUG, { fetch });
		return { tournament, standings, bracket, matches };
	} catch {
		return null;
	}
}

// Where a player stands on the cognomen ladder, and what the next rung costs.
//
// Derived here rather than in the panel because RUNGS lives beside /players and
// $lib/home does not reach into routes. `next` is null at the top of the
// ladder; `current` is null below the first rung, which is where most signed-in
// visitors are early in a season — the panel's primary state, not its edge case.
export interface CognomenProgress {
	current: string | null;
	next: { name: string; games: number; remaining: number } | null;
}

function cognomenProgress(games: number): CognomenProgress {
	const reached = RUNGS.findLast((r) => games >= r.games);
	const next = RUNGS.find((r) => games < r.games);
	return {
		current: reached ? cognomenName(reached.type) : null,
		next: next
			? {
					name: cognomenName(next.type),
					games: next.games,
					remaining: next.games - games,
				}
			: null,
	};
}

// The signed-in viewer's own season, read off the board the season panel's
// standings show — one fetch for both parts of the panel.
export interface YourSeason {
	// The viewer's own name and avatar, carried across so the panel can lead
	// with them. Read from the session rather than the board row, which a
	// player with no games this season doesn't have.
	displayName: string;
	avatarUrl: string;
	// Position in the server's order, +1 — the same rank /players shows, which
	// is the board's own ordering (total, then who reached it first) rather
	// than anything recomputed here. Null for a player with no games this
	// season: they are not on the board, so they have no rank on it.
	rank: number | null;
	games: number;
	cognomen: CognomenProgress;
	// All-time totals, which the board's season window can't answer. Null when
	// the profile read failed or the account has no profile.
	allTimeGames: number | null;
	winRate: number | null;
}

function yourSeason(
	players: PlayedGamesRow[],
	user: UserMe,
	allTime: { total_games: number; win_rate: number | null } | null,
): YourSeason {
	const index = players.findIndex((p) => p.user_id === user.user_id);
	const games = index === -1 ? 0 : players[index].total;
	return {
		displayName: user.display_name,
		avatarUrl: user.avatar_url,
		rank: index === -1 ? null : index + 1,
		games,
		cognomen: cognomenProgress(games),
		allTimeGames: allTime?.total_games ?? null,
		winRate: allTime?.win_rate ?? null,
	};
}

// The championship matches the viewer can still predict and hasn't. Predictions
// open with the championship, so any other status makes no read. Null when
// there is none, and when the read fails.
async function loadOpenPredictions(
	fetch: typeof globalThis.fetch,
	featured: FeaturedTournament | null,
): Promise<OpenPredictions | null> {
	if (featured?.tournament.status !== "championship") return null;
	try {
		const { matches } = await cloudApi.getTournamentPredictions(
			FEATURED_TOURNAMENT_SLUG,
			{ fetch },
		);
		const open = openPredictions(matches, featured.matches);
		return open.count > 0 ? open : null;
	} catch {
		return null;
	}
}

// The viewer's latest public save, their newest games, and whether they have
// any at all.
//
// The band and the upload prompt need both reads: without the list, a viewer
// with no public game can't be told from one with no games. So either one
// failing leaves out both.
async function loadYourGames(fetch: typeof globalThis.fetch) {
	const [latestRes, list] = await Promise.all([
		cloudApi.getMyLatestPublicGame({ fetch }).catch(() => null),
		cloudApi.browseGames({ fetch, list: "yours" }).catch(() => null),
	]);
	const latest = latestRes && list ? latestRes.latest : null;
	return {
		latest,
		hasNoGames: latestRes !== null && list?.total === 0,
		games: (list?.games ?? [])
			.filter((g) => g.game_id !== latest?.game.game_id)
			.slice(0, YOUR_LATEST_GAMES),
	};
}

export const load: PageLoad = async ({ fetch, parent, url }) => {
	// Old links. Gated pages used to redirect a signed-out visitor to
	// `/?next=<path>`; they now render the sign-in card in place (#428), so a
	// `/?next=…` URL is only ever a bookmarked or shared one. Forward every
	// visitor to the target, signed in or not: a signed-out one lands on the
	// target's own gate. Before the parent wait, because the redirect needs no
	// user. Skip home targets so a self-referential `/?next=…` can't loop.
	const nextParam = url.searchParams.get("next");
	if (nextParam) {
		const target = safeNext(nextParam);
		if (target !== "/" && !target.startsWith("/?")) {
			throw redirect(303, target);
		}
	}

	const { user } = await parent();

	// All fetches are best-effort: a transient worker hiccup shouldn't
	// blank the home page. Failures fall through to empty — the section
	// just shows its empty-state copy.
	//
	// A spent read budget is the exception, on the recent games read only. Its
	// empty state reads as "nothing has been shared lately", which is a different
	// and wrong answer to "you've made too many requests" — and it hides the
	// thing an operator most needs to see, since this page is the busiest reader
	// of the anon_read budget. Same rule as every sibling loader, via
	// rethrowRateLimit.
	//
	// The three video feeds, the curated screenshot strip and the articles read
	// are deliberately outside the read budgets and answer 200 by construction —
	// each handler swallows its own upstream failures to an empty list — so
	// there is no 429 for them to re-throw. The strip's read is the one screenshot read with no
	// budget, because it is viewer-independent and therefore edge-cacheable,
	// where the galleries are neither.
	//
	// Every other budgeted read drops its panel instead. The season board is the
	// asymmetry worth naming: /players re-throws its own 429 because a spent
	// budget there means the archive walk that spent it, and the page has nothing
	// else to show. Here it is one panel of many, and blanking the landing page
	// over it would be the wrong trade.
	// The season in progress — allSeasons() grows by itself as time passes, so
	// the last entry is today's and no deploy rolls a season over.
	const seasons = allSeasons();
	const season = seasons[seasons.length - 1];
	const featuredPromise = loadFeaturedTournament(fetch);
	const [
		recentRes,
		creatorVideos,
		tournamentVideos,
		featuredVideos,
		featuredScreenshots,
		articles,
		featured,
		seasonBoard,
		homeSummary,
		profile,
		yourGames,
		predictions,
		opponents,
		latestTournamentGame,
	] = await Promise.all([
		cloudApi.listPublicRecent({ fetch }).catch((err: unknown) => {
			rethrowRateLimit(err);
			return { games: [] };
		}),
		cloudApi.getCreatorVideos({ fetch }).catch(() => []),
		cloudApi.getTournamentVideos({ fetch }).catch(() => []),
		cloudApi.getFeaturedVideos({ fetch }).catch(() => []),
		cloudApi.getFeaturedScreenshots({ fetch }).catch(() => []),
		cloudApi.getHomeArticles({ fetch }).catch((): HomeArticle[] => []),
		featuredPromise,
		cloudApi
			.getPlayerLeaderboard({ fetch, since: season.since, until: season.until })
			.catch(() => ({ players: [] })),
		cloudApi
			.getHomeSummary({ fetch })
			.catch(() => ({ summary: null, records: null })),
		// All-time games and win rate, which the season board can't answer — and
		// the one read on this page that spends no budget at all
		// (GET /v1/users/:user_id neither gates nor counts). Skipped for an
		// anonymous visitor, who has no panel to feed.
		user
			? cloudApi.getUserProfile(user.user_id, { fetch }).catch(() => null)
			: null,
		user ? loadYourGames(fetch) : null,
		user ? featuredPromise.then((f) => loadOpenPredictions(fetch, f)) : null,
		user
			? cloudApi.getMyOpponents({ fetch }).then(
					(res) => res.opponents.slice(0, SUGGESTED_OPPONENTS),
					() => [],
				)
			: [],
		// Signed out, the band /games leads with takes the latest save's place.
		user
			? null
			: cloudApi
					.getTournamentLatestGame(FEATURED_TOURNAMENT_SLUG, { fetch })
					.then((res) => res.latest)
					.catch(() => null),
	]);

	return {
		recentGames: recentRes.games.slice(
			0,
			user ? RECENT_GAMES_SIGNED_IN : RECENT_GAMES,
		),
		yourGames,
		predictions,
		opponents,
		latestTournamentGame,
		featured,
		// The season standings panel and "Your season" read the same board: the
		// panel takes the top rows, the viewer's own line is looked up across the
		// whole of it, so a player ranked 40th still sees their number.
		season,
		seasonPlayers: seasonBoard.players.slice(0, SEASON_STANDINGS_ROWS),
		yourSeason: user
			? yourSeason(seasonBoard.players, user, profile?.summary ?? null)
			: null,
		homeSummary: homeSummary.summary,
		homeRecords: homeSummary.records,
		// The curated strip, already capped and ordered by the Worker — a star is
		// the whole selection here, so there is nothing to merge or re-sort and no
		// second cap to disagree with its LIMIT.
		screenshots: featuredScreenshots,
		feed: buildFeed<TournamentVideo, HomeArticle>({
			featuredVideos,
			creatorVideos,
			tournamentVideos,
			articles,
		}),
	};
};
