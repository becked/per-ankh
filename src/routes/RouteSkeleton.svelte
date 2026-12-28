<script lang="ts">
	// One route's skeleton, by its key in ROUTE_SKELETONS ($lib/route-skeletons).
	// More than one place draws one, such as the root layout while a
	// cross-route navigation is pending (#397).
	import type { RouteId } from "$app/types";
	import type { SkeletonKey } from "$lib/route-skeletons";
	import ProfileSkeleton from "$lib/users/ProfileSkeleton.svelte";
	import GameSkeleton from "./games/[id]/GameSkeleton.svelte";
	import GamesSkeleton from "./games/GamesSkeleton.svelte";
	import GenericSkeleton from "./GenericSkeleton.svelte";
	import StatsSkeleton from "./stats/StatsSkeleton.svelte";
	import TournamentSkeleton from "./tournaments/[slug]/TournamentSkeleton.svelte";

	let {
		key,
		routeId,
		tab,
		source,
	}: {
		key: SkeletonKey;
		// The destination's route id, for the skeletons that draw one of several
		// views, such as a game's.
		routeId: RouteId | null;
		// The destination's ?tab=, for the profile's tab bar.
		tab: string | null;
		// The destination's ?source=, which Explore has once a question is asked.
		source: string | null;
	} = $props();
</script>

{#if key === "profile"}
	<ProfileSkeleton {tab} />
{:else if key === "stats" || key === "explore"}
	<StatsSkeleton {routeId} {source} />
{:else if key === "game"}
	<GameSkeleton {routeId} />
{:else if key === "games"}
	<GamesSkeleton />
{:else if key === "tournament"}
	<TournamentSkeleton />
{:else}
	<GenericSkeleton />
{/if}
