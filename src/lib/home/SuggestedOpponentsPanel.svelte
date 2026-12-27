<script lang="ts">
	// Players suggested to a signed-in viewer as opponents. The page leaves the
	// panel out when there are none.
	import type { RecommendedOpponent, UserMe } from "$lib/api-cloud";
	import Panel from "$lib/ui/Panel.svelte";
	import OpponentCard from "$lib/users/OpponentCard.svelte";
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
	<!-- content-start keeps a card's contents at the top when it is stretched to
	     its neighbour's height. -->
	<div class="@container">
		<ul class="grid grid-cols-1 gap-2 @[28rem]:grid-cols-2">
			{#each opponents as opponent (opponent.user_id)}
				<li class="flex min-w-0">
					<OpponentCard
						{opponent}
						compact
						class="min-w-0 flex-1 content-start bg-surface-raised"
					/>
				</li>
			{/each}
		</ul>
	</div>
</Panel>
