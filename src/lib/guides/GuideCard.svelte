<script module lang="ts">
	import type { OwnGuideListItem } from "$lib/api-cloud";

	// A row of the author's own list for a guide never published.
	export type DraftGuide = OwnGuideListItem & { published: null };
</script>

<script lang="ts">
	// One guide as a discovery card, shared by the home Guides panel
	// (GuidesPanel) and a profile Guides tab (GuidesTab), the way VideoCard
	// serves the home feed and the profile Videos tab.
	//
	// A raised card like RecentSaveCard and VideoCard: a guide is an item to
	// open, like a game or a video. A stretched link opens the guide from
	// anywhere on the card.
	//
	// The home payload carries the author; the profile payload does not, since
	// every guide there is that one user's. With an author, the date pill sits
	// across from the author under the title. Without one, the pill sits alone
	// above the title, right-aligned, as on VideoCard's profile cards. The
	// excerpt is empty for a guide with no text, only images.
	//
	// A draft, on its author's own tab, has no page and no publish date. Its
	// card opens the editor, and the date pill reads "Draft".
	import { resolve } from "$app/paths";
	import type { HomeGuide, ProfileGuide } from "$lib/api-cloud";
	import { guideDisplayTitle } from "$lib/guides/content";
	import ProfileLink from "$lib/ProfileLink.svelte";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";
	import { formatDate } from "$lib/utils/formatting";

	let {
		guide,
	}: {
		guide: (ProfileGuide & Partial<Pick<HomeGuide, "author">>) | DraftGuide;
	} = $props();

	const draft = $derived("published" in guide ? guide : null);
	const published = $derived("published" in guide ? null : guide);
	const title = $derived(draft ? guideDisplayTitle(draft.title) : guide.title);
	const author = $derived(published?.author ?? null);
</script>

<!-- "Draft" is a status word, set like the status on TournamentRowCard and
     ChallengeRowCard; a date stays as written. -->
{#snippet datePill()}
	<span
		class="ml-auto shrink-0 rounded bg-amber-700/40 px-1.5 py-0.5 text-xs text-amber-300 {published
			? ''
			: 'uppercase tracking-wide'}"
	>
		{published ? formatDate(published.first_published_at) : "Draft"}
	</span>
{/snippet}

<div
	class="relative flex h-full flex-col rounded-lg bg-surface-raised p-3 transition duration-150 hover:-translate-y-0.5 hover:shadow-lg"
>
	<!-- Stretched-link overlay, as on RecentSaveCard and VideoCard: the whole
	     card opens the guide, and the author link sits above it (higher
	     z-index) so it wins clicks on the name/avatar. -->
	<a
		href={published
			? resolve("/guides/[slug]", { slug: published.slug })
			: resolve("/guides/edit/[id]", { id: guide.guide_id })}
		class="absolute inset-0 z-10 rounded-lg"
		aria-label={title}
	></a>
	{#if author}
		<span class="font-bold text-gray-200">{title}</span>
		<!-- Author (left) + first-publish date (right), the date pill
		     RecentSaveCard and VideoCard put at the right of their header. -->
		<div class="mt-1 flex items-center gap-2 text-xs text-tan">
			<ProfileLink
				userId={author.user_id}
				slug={author.slug}
				tab="guides"
				class="relative z-20 flex items-center gap-1.5 hover:text-orange"
			>
				<PlayerAvatar avatarUrl={author.avatar_url} size={16} />
				{author.display_name}
			</ProfileLink>
			{@render datePill()}
		</div>
	{:else}
		<!-- The first-publish date or "Draft" alone, right-aligned above the
		     title, as VideoCard's header is on a profile's Videos tab. -->
		<div class="mb-1 flex">
			{@render datePill()}
		</div>
		<span class="font-bold text-gray-200">{title}</span>
	{/if}
	{#if guide.excerpt}
		<p class="mt-2 line-clamp-3 text-sm text-gray-400">
			{guide.excerpt}
		</p>
	{/if}
</div>
