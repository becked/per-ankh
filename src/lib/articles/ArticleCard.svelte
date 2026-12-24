<script module lang="ts">
	import type { OwnArticleListItem } from "$lib/api-cloud";

	// A row of the author's own list for an article never published.
	export type DraftArticle = OwnArticleListItem & { published: null };
</script>

<script lang="ts">
	// One article as a discovery card, shared by the article lists, such as the home
	// Articles panel (ArticlesPanel), the way VideoCard serves the video feeds.
	//
	// A raised card like RecentSaveCard and VideoCard: an article is an item to
	// open, like a game or a video. A stretched link opens the article from
	// anywhere on the card.
	//
	// The home payload carries the author; the profile payload does not, since
	// every article there is that one user's. With an author, the date pill sits
	// across from the author under the title. Without one, the pill sits alone
	// above the title, right-aligned, as on VideoCard's profile cards. The
	// excerpt is empty for an article with no text outside its headings and
	// tables.
	//
	// A draft, on its author's own tab, has no page and no publish date. Its
	// card opens the editor, and the date pill reads "Draft".
	import { resolve } from "$app/paths";
	import type { HomeArticle, ProfileArticle } from "$lib/api-cloud";
	import { articleDisplayTitle } from "$lib/articles/content";
	import ProfileLink from "$lib/ProfileLink.svelte";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";
	import { formatDate } from "$lib/utils/formatting";

	let {
		article,
	}: {
		article:
			(ProfileArticle & Partial<Pick<HomeArticle, "author">>) | DraftArticle;
	} = $props();

	const draft = $derived("published" in article ? article : null);
	const published = $derived("published" in article ? null : article);
	const title = $derived(
		draft ? articleDisplayTitle(draft.title) : article.title,
	);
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
	class="relative flex h-full flex-col rounded-lg bg-surface-raised p-3 transition duration-150 hover:shadow-lg"
>
	<!-- Stretched-link overlay, as on RecentSaveCard and VideoCard: the whole
	     card opens the article, and the author link sits above it (higher
	     z-index) so it wins clicks on the name/avatar. -->
	<a
		href={published
			? resolve("/articles/[slug]", { slug: published.slug })
			: resolve("/articles/edit/[id]", { id: article.article_id })}
		class="absolute inset-0 z-10 rounded-lg"
		aria-label={title}
	></a>
	{#if !author}
		<!-- The first-publish date or "Draft" alone, right-aligned above the
		     title, as VideoCard's header is on a profile's Videos tab. -->
		<div class="mb-2 flex">
			{@render datePill()}
		</div>
	{/if}
	<span class="font-bold text-gray-200">{title}</span>
	{#if author}
		<!-- Author (left) + first-publish date (right), the date pill
		     RecentSaveCard and VideoCard put at the right of their header. -->
		<div class="mt-1 flex items-center gap-2 text-xs text-tan">
			<ProfileLink
				userId={author.user_id}
				slug={author.slug}
				tab="articles"
				class="relative z-20 flex items-center gap-1.5 hover:text-orange"
			>
				<PlayerAvatar avatarUrl={author.avatar_url} size={16} />
				{author.display_name}
			</ProfileLink>
			{@render datePill()}
		</div>
	{/if}
	{#if article.excerpt}
		<p class="mt-2 line-clamp-3 text-sm text-gray-400">
			{article.excerpt}
		</p>
	{/if}
</div>
