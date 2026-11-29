<script lang="ts">
	// The home page's guides (issue #401): admin-featured guides first, then
	// the newest by first publish, in the order GET /v1/guides returns them.
	//
	// Signed in, the panel is also the way to the author's own guides, so it
	// shows even when nothing is published yet. Signed out with nothing to
	// read, the caller drops it, the way the screenshot strip drops.
	import { resolve } from "$app/paths";
	import type { HomeGuide } from "$lib/api-cloud";
	import ProfileLink from "$lib/ProfileLink.svelte";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";
	import Panel from "$lib/ui/Panel.svelte";
	import PanelInset from "$lib/ui/PanelInset.svelte";

	let {
		guides,
		signedIn,
		class: className = "",
	}: { guides: HomeGuide[]; signedIn: boolean; class?: string } = $props();
</script>

<Panel title="Guides" class={className}>
	{#if guides.length === 0}
		<p class="text-sm text-tan opacity-70">
			No guides have been published yet.
		</p>
	{:else}
		<ul class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
			{#each guides as guide (guide.guide_id)}
				<li>
					<PanelInset class="flex h-full flex-col">
						<a
							href={resolve("/guides/[slug]", { slug: guide.slug })}
							class="font-bold text-gray-200 hover:text-orange"
						>
							{guide.title}
						</a>
						<span class="mt-1 flex text-xs text-tan">
							<ProfileLink
								userId={guide.author.user_id}
								slug={guide.author.slug}
								class="flex items-center gap-1.5 hover:text-orange"
							>
								<PlayerAvatar avatarUrl={guide.author.avatar_url} size={16} />
								{guide.author.display_name}
							</ProfileLink>
						</span>
						{#if guide.excerpt}
							<p class="mt-2 line-clamp-3 text-sm text-gray-400">
								{guide.excerpt}
							</p>
						{/if}
					</PanelInset>
				</li>
			{/each}
		</ul>
	{/if}
	{#if signedIn}
		<div class="mt-3 text-right">
			<a
				href={resolve("/guides/mine")}
				class="text-sm font-semibold text-orange hover:underline"
			>
				Write a guide
			</a>
		</div>
	{/if}
</Panel>
