// Which skeleton the root layout shows while a cross-route navigation is
// pending (#397), and whether a navigation warrants one at all. A page gate
// (#428) reads the same map: the root +error.svelte draws a route's skeleton,
// dimmed, behind the sign-in card, unless the route's entry is "generic".
//
// The map is typed against the generated RouteId union, so a route added under
// src/routes fails svelte-check until it has an entry here — the check
// tournament/views.ts and StatsHeader rely on for their route ids. An entry
// names a destination's skeleton, or "generic" for the floor every other route
// gets.
import type { NavigationTarget } from "@sveltejs/kit";
import type { RouteId } from "$app/types";

export type SkeletonKey =
	"profile" | "stats" | "explore" | "game" | "games" | "tournament" | "generic";

// Long enough that a preloaded or cached navigation lands first and never
// flashes a skeleton. A starting value, tuned by hand.
export const SKELETON_DELAY_MS = 150;

const ROUTE_SKELETONS: Record<RouteId, SkeletonKey> = {
	"/": "generic",
	"/account": "generic",
	"/admin": "generic",
	"/auth/callback": "generic",
	"/challenges": "generic",
	"/challenges/new": "generic",
	"/challenges/[number]": "generic",
	"/articles/[slug]": "generic",
	"/articles/edit/[id]": "generic",
	"/guides/[slug]": "generic",
	"/guides/edit/[id]": "generic",
	"/players": "generic",
	"/share/[id]": "generic",
	"/tournaments": "generic",
	"/tournaments/guide": "generic",
	"/upload": "generic",

	// RouteId also names the directories that only hold child routes. No
	// navigation lands on one.
	"/auth": "generic",
	"/articles": "generic",
	"/articles/edit": "generic",
	"/guides": "generic",
	"/guides/edit": "generic",
	"/share": "generic",
	"/u": "generic",
	"/users": "generic",

	// /users/[user_id] 307s to /u/[slug] for a user with a slug, and the
	// redirect moves navigating.to mid-flight. Both have to name the same
	// skeleton or it swaps once when the redirect lands. The two redirect-only
	// routes take the key of the profile they end on for a signed-in visitor,
	// for the same reason: /dashboard → /users/[user_id], and
	// /users/[user_id]/stats → /users/[user_id]?tab=stats. (A signed-out
	// visitor's /dashboard stays put and shows the sign-in card over this
	// skeleton.)
	"/u/[slug]": "profile",
	"/users/[user_id]": "profile",
	"/users/[user_id]/stats": "profile",
	"/dashboard": "profile",

	"/games": "games",

	// Charts and Explore both draw StatsHeader, but each page renders its own
	// copy and runs its own load, so a switch between them leaves the page on
	// screen. Two keys make that switch show a skeleton. StatsSkeleton draws
	// both, with the body of the view being opened.
	"/stats": "stats",
	"/stats/explore": "explore",

	// Every view under games/[id] shares its +layout.ts, keyed on params.id,
	// and none has a load of its own. A switch between them reruns no load, so
	// there is nothing to wait for.
	"/games/[id]": "game",
	"/games/[id]/map": "game",
	"/games/[id]/screenshots": "game",

	// The tournament header and view tabs live in the [slug] layout. A sub-tab
	// switch keeps them on screen and shows no skeleton while it loads.
	"/tournaments/[slug]": "tournament",
	"/tournaments/[slug]/matches": "tournament",
	"/tournaments/[slug]/stats": "tournament",
	"/tournaments/[slug]/videos": "tournament",
	"/tournaments/[slug]/predictions": "tournament",
};

export function skeletonFor(routeId: RouteId | null): SkeletonKey {
	return routeId == null ? "generic" : ROUTE_SKELETONS[routeId];
}

// What a navigation is compared on. Routes that share a skeleton count as one
// page, so a switch between them keeps the nested chrome on screen. A generic
// route is only ever itself: two generic routes are two different pages.
function identity(target: NavigationTarget): string {
	const key = skeletonFor(target.route.id);
	return key === "generic" ? (target.route.id ?? "") : key;
}

function sameParams(
	a: Record<string, string> | null,
	b: Record<string, string> | null,
): boolean {
	const aKeys = Object.keys(a ?? {});
	return (
		aKeys.length === Object.keys(b ?? {}).length &&
		aKeys.every((k) => a?.[k] === b?.[k])
	);
}

/**
 * The skeleton a pending navigation should show, or null for none. A
 * navigation shows one when it leaves the entity on screen: a different page,
 * or the same page for a different entity (one profile to another, one game to
 * another). The same page with the same params — a game's analysis and map
 * views, a tournament's sub-tabs, a search-param swap — shows none.
 */
export function pendingSkeleton(nav: {
	from: NavigationTarget | null;
	to: NavigationTarget | null;
}): SkeletonKey | null {
	const { from, to } = nav;
	if (!to) return null;
	if (
		from &&
		identity(from) === identity(to) &&
		sameParams(from.params, to.params)
	) {
		return null;
	}
	return skeletonFor(to.route.id);
}
