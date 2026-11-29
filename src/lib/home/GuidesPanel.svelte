<script lang="ts">
	// The home page's guides (issue #401): admin-featured guides first, then
	// the newest by first publish, in the order GET /v1/guides returns them.
	//
	// A new guide starts on the author's profile Guides tab, which also lists
	// their own guides, drafts included.
	//
	// Each guide is a raised card like RecentSaveCard and VideoCard, not a
	// recessed PanelInset: a guide is an item to open, like a game or a video.
	import { resolve } from "$app/paths";
	import type { HomeGuide } from "$lib/api-cloud";
	import ProfileLink from "$lib/ProfileLink.svelte";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";
	import Panel from "$lib/ui/Panel.svelte";
	import { formatDate } from "$lib/utils/formatting";

	let { guides }: { guides: HomeGuide[] } = $props();
</script>

<Panel title="Guides">
	<ul class="grid gap-3 sm:grid-cols-2">
		{#each guides as guide (guide.guide_id)}
			<li>
				<div
					class="relative flex h-full flex-col rounded-lg bg-surface-raised p-3 transition duration-150 hover:-translate-y-0.5 hover:shadow-lg"
				>
					<!-- Stretched-link overlay, as on RecentSaveCard and VideoCard: the
					     whole card opens the guide, and the author link sits above it
					     (higher z-index) so it wins clicks on the name/avatar. -->
					<a
						href={resolve("/guides/[slug]", { slug: guide.slug })}
						class="absolute inset-0 z-10 rounded-lg"
						aria-label={guide.title}
					></a>
					<span class="font-bold text-gray-200">{guide.title}</span>
					<!-- Author (left) + first-publish date (right), the date pill
					     RecentSaveCard and VideoCard put at the right of their header. -->
					<div class="mt-1 flex items-center gap-2 text-xs text-tan">
						<ProfileLink
							userId={guide.author.user_id}
							slug={guide.author.slug}
							class="relative z-20 flex items-center gap-1.5 hover:text-orange"
						>
							<PlayerAvatar avatarUrl={guide.author.avatar_url} size={16} />
							{guide.author.display_name}
						</ProfileLink>
						<span
							class="ml-auto shrink-0 rounded bg-amber-700/40 px-1.5 py-0.5 text-xs text-amber-300"
						>
							{formatDate(guide.first_published_at)}
						</span>
					</div>
					{#if guide.excerpt}
						<p class="mt-2 line-clamp-3 text-sm text-gray-400">
							{guide.excerpt}
						</p>
					{/if}
				</div>
			</li>
		{/each}
	</ul>
</Panel>
