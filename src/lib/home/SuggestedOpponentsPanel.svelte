<script lang="ts">
	// Players suggested to a signed-in viewer as opponents. The page leaves the
	// panel out when there are none.
	import type { RecommendedOpponent, UserMe } from "$lib/api-cloud";
	import {
		HOME_ROW,
		HOME_ROW_SUB,
		HOME_ROW_TITLE,
	} from "$lib/home/row-classes";
	import ProfileLink from "$lib/ProfileLink.svelte";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";
	import { COARSE_TAP_TARGET } from "$lib/ui/classes";
	import Panel from "$lib/ui/Panel.svelte";
	import { profileHref } from "$lib/utils/profile-href";

	let {
		opponents,
		user,
	}: {
		opponents: RecommendedOpponent[];
		user: UserMe;
	} = $props();
</script>

<Panel
	title="Suggested opponents"
	link={{
		label: "All suggestions",
		href: profileHref(user, { tab: "suggested" }),
	}}
>
	<ul class="flex flex-col gap-2">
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
