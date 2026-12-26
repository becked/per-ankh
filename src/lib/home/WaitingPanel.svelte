<script lang="ts">
	// What a signed-in viewer can act on: championship matches they haven't
	// predicted, then players suggested as opponents. The page leaves the panel
	// out when it has neither.
	import { resolve } from "$app/paths";
	import type { RecommendedOpponent, UserMe } from "$lib/api-cloud";
	import {
		HOME_ROW,
		HOME_ROW_SUB,
		HOME_ROW_TITLE,
	} from "$lib/home/row-classes";
	import ProfileLink from "$lib/ProfileLink.svelte";
	import { clockFaceIs12Hour } from "$lib/stores/clock-face.svelte";
	import { clockZone } from "$lib/stores/zone-preference.svelte";
	import { FEATURED_TOURNAMENT_SLUG } from "$lib/tournament/featured";
	import type { OpenPredictions } from "$lib/tournament/open-predictions";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";
	import { COARSE_TAP_TARGET } from "$lib/ui/classes";
	import Panel from "$lib/ui/Panel.svelte";
	import { formatScheduledInZone, plural } from "$lib/utils/formatting";
	import { profileHref } from "$lib/utils/profile-href";

	let {
		predictions,
		opponents,
		user,
	}: {
		// Null when there is none to make.
		predictions: OpenPredictions | null;
		opponents: RecommendedOpponent[];
		user: UserMe;
	} = $props();
</script>

<Panel
	title="Waiting for you"
	link={opponents.length > 0
		? {
				label: "Suggested opponents",
				href: profileHref(user, { tab: "suggested" }),
			}
		: undefined}
>
	<ul class="flex flex-col gap-2">
		{#if predictions}
			<li>
				<a
					href={resolve("/tournaments/[slug]/predictions", {
						slug: FEATURED_TOURNAMENT_SLUG,
					})}
					class="block {HOME_ROW} transition duration-150 hover:shadow-lg"
				>
					<p class={HOME_ROW_TITLE}>
						{plural(predictions.count, "match", "matches")} to predict
					</p>
					{#if predictions.firstLockAt}
						<p class={HOME_ROW_SUB}>
							The first locks {formatScheduledInZone(
								predictions.firstLockAt,
								clockZone(),
								clockFaceIs12Hour(),
							)}
						</p>
					{/if}
				</a>
			</li>
		{/if}
		{#each opponents as opponent (opponent.user_id)}
			<li class="flex items-center gap-2.5 {HOME_ROW}">
				<PlayerAvatar avatarUrl={opponent.avatar_url} size={28} />
				<div class="min-w-0">
					<ProfileLink
						userId={opponent.user_id}
						slug={opponent.slug}
						class="{HOME_ROW_TITLE} hover:text-orange {COARSE_TAP_TARGET}"
					>
						{opponent.display_name}
					</ProfileLink>
					{#if opponent.map}
						<p class={HOME_ROW_SUB}>{opponent.map.name}</p>
					{/if}
				</div>
			</li>
		{/each}
	</ul>
</Panel>
