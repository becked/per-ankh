// Tournament rate-limit ceilings. Hardcoded, except the three per-IP read
// ceilings (tournamentViewPerHour / tournamentListViewPerHour /
// tournamentLinkViewPerHour below) — the "operators need to retune during a
// live event" case this file anticipated actually happened, so those are
// wrangler vars with the constants as their defaults.
//
// Those three are separate budgets because they are drawn on by three
// different populations. A shared budget means the busiest surface decides
// when the others start refusing, and the surface with the most traffic is
// never the one you meant to protect: /games/* crawling took the tournament
// pages down on 2026-08-05. When adding a public read, give it the
// budget of the page it is fetched by, not of the feature it belongs to.

import { ceilingFrom } from "../read-budget";

// Per-user admin mutation budget. Spec said 30/hour/tournament; we
// simplified to per-user because the threat model (stolen admin
// session) is identical at our 4-admin-per-tournament scale.
export const TOURNAMENT_ADMIN_ACTIONS_PER_HOUR = 30;

// Per-user budget for match scheduling edits (scheduled time, stream link,
// caster). Separate from the admin budget because participants — not just
// admins — can schedule their own matches, and a participant has no admin
// budget to draw from. Generous: setting a time/stream/caster on a match is a
// handful of edits per match per player.
export const TOURNAMENT_SCHEDULE_ACTIONS_PER_HOUR = 60;

// Per-user budget for championship prediction writes (predictions.ts): making,
// changing or clearing a match pick or the champion pick. Counted per write
// that commits, like the schedule budget; a refused write costs nothing. A
// clear with no pick to remove succeeds, so it counts too. A 16-match round is
// 16 picks, so this leaves room to change your mind many times over.
export const TOURNAMENT_PREDICTION_ACTIONS_PER_HOUR = 120;

// Per-IP budget for the public tournament reads, such as the page read and
// the stats endpoints. Every read that calls enforceTournamentViewRateLimit,
// directly or through loadTournamentForViewer or loadViewableTournament,
// spends it; `git grep -n 'enforceTournamentViewRateLimit(\|loadTournamentForViewer(\|loadViewableTournament('`
// finds them. Scraper User-Agents bypass.
//
// Counted in *reads*, and every read charges — there is no cheaper class of
// read and no caller who pays less (see enforceReadRateLimit). A cold
// /tournaments/[slug] makes one, the page read; the predictions page makes two,
// and two more per pick, which refreshes both; the stats page makes three. So
// this number is roughly 2400 tournament page loads an hour, or 800 of the
// stats page, and it means the same thing whether the visitor arrived by a
// server-rendered load or by clicking through a hydrated one.
//
// 2400 rather than the 600 it was through #196: at 600 reads a visitor met the
// ceiling after ~150 page loads, when a page was four reads, which is
// reachable by browsing. The page read since made a page one read, so 2400 is
// now four times the headroom it was set for; what the number should be per
// page is open in issue #364.
//
// Deliberately *not* the tournament list read — see
// TOURNAMENT_LIST_VIEW_PER_HOUR.
//
// The default only — read the effective ceiling with tournamentViewPerHour().
export const TOURNAMENT_VIEW_PER_HOUR = 2400;

// Effective per-IP tournament view ceiling: the TOURNAMENT_VIEW_PER_HOUR var
// when it parses, the constant above otherwise.
//
// The var exists so an operator can retune mid-event without a redeploy —
// `npx wrangler secret put TOURNAMENT_VIEW_PER_HOUR` takes effect immediately,
// the same lever UPLOADS_ENABLED documents. It lasts until the next deploy,
// which puts the wrangler.toml value back — the caveat is on the vars there.
// Unset behaves exactly as the constant did when it was the only source.
export function tournamentViewPerHour(env: {
	TOURNAMENT_VIEW_PER_HOUR?: string;
}): number {
	return ceilingFrom(
		env.TOURNAMENT_VIEW_PER_HOUR,
		TOURNAMENT_VIEW_PER_HOUR,
		"TOURNAMENT_VIEW_PER_HOUR",
	);
}

// Per-IP budget for the tournament list read (GET /v1/tournaments). Its own
// budget, deliberately not the tournament pages' one: an index page's list read
// must not decide when the pages it links to start refusing — the same coupling
// that took the tournament pages down on 2026-08-05 with /games/* as the busy
// surface instead.
//
// A page that lists tournaments spends it, such as /tournaments. Home does
// NOT, and never did in the shape this comment used to claim: src/routes/
// +page.ts spends anon_read on the discovery feed, one tournament_view slot on
// the Featured Tournament panel (the page read), one season_view on the
// leaderboard, one home_summary_view on the stats panels and, signed in, two
// game_list_view slots on the viewer's own games — and the video feeds, which
// are outside the read budgets entirely.
//
// That tournament_view slot is the exception this file's rule warns about,
// taken with its eyes open: home rides the tournament pages' budget, which is
// exactly the coupling the paragraph above argues against. What makes it
// acceptable is the arithmetic rather than a change of principle — at two
// slots a load, the most home spends, 1200 loads an hour per IP, more headroom
// than anon_read's 200 leaves the same page — and naming the exception here is
// cheaper than leaving the doctrine claiming something untrue. A signed-in
// home load during the championship spends a second slot, on the predictions
// read.
//
// The /games band is a second exception of the same kind. Its latest-game
// read spends one slot on each load of /games, and every control change
// there is a load. A signed-out home load makes the same read, so it spends
// two slots in all.
//
// 600 is one read per page load, so 600 loads. The view ceiling is 2400 for
// the same one read per tournament page; see TOURNAMENT_VIEW_PER_HOUR for why
// the two differ.
//
// The default only — read the effective ceiling with tournamentListViewPerHour().
export const TOURNAMENT_LIST_VIEW_PER_HOUR = 600;

// Effective per-IP list ceiling, on the same lever as the other two. When it
// is spent, the /tournaments index shows a 429 page and the admin dashboard's
// tournament list is empty, so it may need moving mid-event.
export function tournamentListViewPerHour(env: {
	TOURNAMENT_LIST_VIEW_PER_HOUR?: string;
}): number {
	return ceilingFrom(
		env.TOURNAMENT_LIST_VIEW_PER_HOUR,
		TOURNAMENT_LIST_VIEW_PER_HOUR,
		"TOURNAMENT_LIST_VIEW_PER_HOUR",
	);
}

// Per-IP budget for the game→tournament link read
// (GET /v1/games/:id/tournament-link). Its own budget, deliberately not the
// tournament one: every /games/[id] render calls it whether or not the game is
// linked, so on the tournament budget a crawl of game pages spends the
// tournament pages' allowance and takes /tournaments/* down with it — which is
// exactly what happened on 2026-08-05.
//
// Set above ANON_READS_PER_HOUR (200, the anonymous ceiling on the game read
// this one accompanies) so it is never the limit a real visitor meets first;
// it is a backstop on an endpoint that would otherwise be unmetered, not a
// constraint on browsing. When it does fire, the game page's loader already
// swallows the failure and hides the tournament banner.
//
// The default only — read the effective ceiling with tournamentLinkViewPerHour().
export const TOURNAMENT_LINK_VIEW_PER_HOUR = 600;

// Effective per-IP link ceiling, tunable on the same lever as the view one
// above. Splitting the budgets is what keeps a game-page crawl off the
// tournament pages; it doesn't stop the crawl from draining *this* budget, and
// then every server-rendered game page loses its tournament banner until the
// hour rolls. That's the case where an operator wants this number moved, and
// it's the same incident — so the knob has to be here too, not a redeploy away.
export function tournamentLinkViewPerHour(env: {
	TOURNAMENT_LINK_VIEW_PER_HOUR?: string;
}): number {
	return ceilingFrom(
		env.TOURNAMENT_LINK_VIEW_PER_HOUR,
		TOURNAMENT_LINK_VIEW_PER_HOUR,
		"TOURNAMENT_LINK_VIEW_PER_HOUR",
	);
}

// Per-user budget for tournament creation. Tighter than admin mutations:
// creating a tournament adds rows + an admin row + squats a slug, and
// the legitimate use case (an organizer setting up a new event) is rare
// enough that 5/hour is generous. Spam at this rate is bounded by the
// cost of acquiring Discord accounts.
export const TOURNAMENT_CREATE_PER_USER_PER_HOUR = 5;

// Per-user budget for the TO-only CSV export. The work is cheap (bounded D1
// reads, no R2), so this is a runaway-client backstop rather than a real
// constraint — and every export that succeeds writes a 'tournament_export'
// audit event, so the counter doubles as an export log. 30/hour is generous for an organizer
// pulling results.
export const TOURNAMENT_EXPORT_PER_HOUR = 30;
