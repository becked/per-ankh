<script lang="ts">
	// One published guide as a discovery card, shared by the home Guides panel
	// (GuidesPanel) and a visitor's view of a profile Guides tab (GuidesTab), the
	// way VideoCard serves the home feed and the profile Videos tab.
	//
	// A raised card like RecentSaveCard and VideoCard: a guide is an item to
	// open, like a game or a video. A stretched link opens the guide from
	// anywhere on the card.
	//
	// The home payload carries the author; the profile payload does not, since
	// every guide there is that one user's. The author row renders when the
	// guide has one, and the date pill stays right-aligned without it, as on
	// VideoCard. The excerpt is empty for a guide with no text, only images.
	import { resolve } from "$app/paths";
	import type { HomeGuide, ProfileGuide } from "$lib/api-cloud";
	import ProfileLink from "$lib/ProfileLink.svelte";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";
	import { formatDate } from "$lib/utils/formatting";

	let {
		guide,
	}: {
		guide: ProfileGuide & Partial<Pick<HomeGuide, "author">>;
	} = $props();
</script>

<div
	class="relative flex h-full flex-col rounded-lg bg-surface-raised p-3 transition duration-150 hover:-translate-y-0.5 hover:shadow-lg"
>
	<!-- Stretched-link overlay, as on RecentSaveCard and VideoCard: the whole
	     card opens the guide, and the author link sits above it (higher z-index)
	     so it wins clicks on the name/avatar. -->
	<a
		href={resolve("/guides/[slug]", { slug: guide.slug })}
		class="absolute inset-0 z-10 rounded-lg"
		aria-label={guide.title}
	></a>
	<span class="font-bold text-gray-200">{guide.title}</span>
	<!-- Author (left) + first-publish date (right), the date pill RecentSaveCard
	     and VideoCard put at the right of their header. -->
	<div class="mt-1 flex items-center gap-2 text-xs text-tan">
		{#if guide.author}
			<ProfileLink
				userId={guide.author.user_id}
				slug={guide.author.slug}
				class="relative z-20 flex items-center gap-1.5 hover:text-orange"
			>
				<PlayerAvatar avatarUrl={guide.author.avatar_url} size={16} />
				{guide.author.display_name}
			</ProfileLink>
		{/if}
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
