<script lang="ts">
	// One route's skeleton, by its key in ROUTE_SKELETONS ($lib/route-skeletons).
	// Two places draw one: the root layout while a cross-route navigation is
	// pending (#397), and the root +error.svelte behind the sign-in card on a
	// page gate (#428).
	import type { RouteId } from "$app/types";
	import type { SkeletonKey } from "$lib/route-skeletons";
	import ProfileSkeleton from "$lib/users/ProfileSkeleton.svelte";
	import GameSkeleton from "./games/[id]/GameSkeleton.svelte";
	import GenericSkeleton from "./GenericSkeleton.svelte";
	import StatsSkeleton from "./stats/StatsSkeleton.svelte";
	import TournamentSkeleton from "./tournaments/[slug]/TournamentSkeleton.svelte";

	let {
		key,
		routeId,
		tab,
	}: {
		key: SkeletonKey;
		// The destination's route id, for the skeletons that draw one of several
		// views (stats and Explore, a game's three views).
		routeId: RouteId | null;
		// The destination's ?tab=, for the profile's tab bar.
		tab: string | null;
	} = $props();
</script>

{#if key === "profile"}
	<ProfileSkeleton {tab} />
{:else if key === "stats" || key === "explore"}
	<StatsSkeleton {routeId} />
{:else if key === "game"}
	<GameSkeleton {routeId} />
{:else if key === "tournament"}
	<TournamentSkeleton />
{:else}
	<GenericSkeleton />
{/if}
