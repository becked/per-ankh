<script lang="ts">
	// One user's articles, on the home panel's ArticleCard. A visitor sees the
	// published articles, newest first publish first. The owner sees the same
	// list with "New article" above it, and their drafts, most recently edited
	// first, in a panel of their own above the published ones. A draft's card
	// opens the editor.
	//
	// The page load fills exactly one of the two lists, by viewer (see
	// profile-load), lazily with the tab. The owner's published articles come
	// from their own list rather than the public read: that read is
	// edge-cached, and an article published a moment ago would be missing from it
	// and already gone from the drafts. The rows are raised cards in a
	// recessed (sunken) panel, matching the Videos and Screenshots tabs beside
	// it.
	import type { OwnArticleListItem, ProfileArticle } from "$lib/api-cloud";
	import { ARTICLE_DRAFTS_MAX } from "$lib/articles/content";
	import ArticleCard, {
		type DraftArticle,
	} from "$lib/articles/ArticleCard.svelte";
	import { startArticle } from "$lib/articles/start-article";
	import {
		PRIMARY_SUNKEN_BTN,
		PROFILE_PANEL_HEADING_CLASS,
	} from "$lib/ui/classes";
	import { toast } from "$lib/ui/toast";

	let {
		isOwner,
		myArticles,
		articles,
	}: {
		isOwner: boolean;
		myArticles: OwnArticleListItem[];
		articles: ProfileArticle[];
	} = $props();

	const drafts = $derived(
		myArticles.filter((g): g is DraftArticle => g.published == null),
	);
	const atDraftCap = $derived(drafts.length >= ARTICLE_DRAFTS_MAX);

	// The owner's published articles in the shape and order a visitor's list
	// has: the published title, newest first publish first. A published article
	// always has a slug (it is set at first publish); the check narrows the
	// type.
	const published = $derived(
		isOwner
			? myArticles
					.flatMap((g): ProfileArticle[] =>
						g.published && g.slug != null
							? [
									{
										article_id: g.article_id,
										slug: g.slug,
										title: g.published.title,
										excerpt: g.excerpt,
										first_published_at: g.published.first_published_at,
									},
								]
							: [],
					)
					.sort((a, b) =>
						b.first_published_at.localeCompare(a.first_published_at),
					)
			: articles,
	);

	let creating = $state(false);

	// A failure toasts, as the article page's star and take-down do.
	async function create(): Promise<void> {
		if (creating) return;
		creating = true;
		try {
			const error = await startArticle();
			if (error) toast.error(error);
		} finally {
			creating = false;
		}
	}
</script>

{#if isOwner}
	<div class="mb-3 flex flex-wrap items-center justify-end gap-3">
		{#if atDraftCap}
			<p class="text-sm text-gray-400">
				You have {ARTICLE_DRAFTS_MAX} unpublished drafts. Publish or delete one to
				start another.
			</p>
		{/if}
		<!-- The sunken step, the article panels' colour: the tab's own background
		     is PRIMARY_BTN's raised surface. -->
		<button
			type="button"
			class={PRIMARY_SUNKEN_BTN}
			disabled={creating || atDraftCap}
			onclick={create}
		>
			New article
		</button>
	</div>
{/if}

<!-- The headings name the two panels apart, in the panel heading
     UserTournamentsTab gives its Matches and Casts. A visitor, or an owner
     with no drafts, has the one panel, which the tab's label already names. -->
<div class="flex flex-col gap-4">
	{#if drafts.length > 0}
		<section
			class="rounded-lg p-4"
			style="background-color: rgb(var(--color-surface-sunken));"
		>
			<h3 class={PROFILE_PANEL_HEADING_CLASS}>Drafts</h3>
			<ul class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
				{#each drafts as draft (draft.article_id)}
					<li>
						<ArticleCard article={draft} />
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	<section
		class="rounded-lg p-4"
		style="background-color: rgb(var(--color-surface-sunken));"
	>
		{#if drafts.length > 0}
			<h3 class={PROFILE_PANEL_HEADING_CLASS}>Published</h3>
		{/if}
		{#if published.length === 0}
			<div class="py-8 text-center text-sm text-gray-400">No articles.</div>
		{:else}
			<ul class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
				{#each published as article (article.article_id)}
					<li>
						<ArticleCard {article} />
					</li>
				{/each}
			</ul>
		{/if}
	</section>
</div>
