<script lang="ts">
	// The newest videos and articles as one list, featured ones first
	// ($lib/home/feed). The switch filters in the browser and isn't in the URL.
	//
	// The whole row opens the item through a stretched link, and the author link
	// and the admin star sit above it (higher z-index) so they win their own
	// clicks, as on VideoCard and ArticleCard.
	import { resolve } from "$app/paths";
	import type { HomeArticle, TournamentVideo } from "$lib/api-cloud";
	import { startArticle } from "$lib/articles/start-article";
	import FeaturedStar from "$lib/FeaturedStar.svelte";
	import { feedRows, type FeedFilter, type FeedItem } from "$lib/home/feed";
	import {
		HOME_ROW,
		HOME_ROW_SUB,
		HOME_ROW_TITLE,
	} from "$lib/home/row-classes";
	import ProfileLink from "$lib/ProfileLink.svelte";
	import { COARSE_TAP_TARGET } from "$lib/ui/classes";
	import Panel from "$lib/ui/Panel.svelte";
	import SegmentedSwitch from "$lib/ui/SegmentedSwitch.svelte";
	import { toast } from "$lib/ui/toast";
	import { formatRelativeToNow } from "$lib/utils/formatting";

	let {
		items,
		signedIn,
	}: {
		items: FeedItem<TournamentVideo, HomeArticle>[];
		// Shows "New article".
		signedIn: boolean;
	} = $props();

	const FILTERS: { key: FeedFilter; label: string }[] = [
		{ key: "all", label: "All" },
		{ key: "video", label: "Videos" },
		{ key: "article", label: "Articles" },
	];

	const hasBoth = $derived(
		items.some((i) => i.type === "video") &&
			items.some((i) => i.type === "article"),
	);
	let chosen = $state<FeedFilter>("all");
	const filter = $derived(hasBoth ? chosen : "all");
	const rows = $derived(feedRows(items, filter));

	let creating = $state(false);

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

	const AUTHOR_LINK = `relative z-20 hover:text-orange hover:underline ${COARSE_TAP_TARGET}`;
</script>

{#snippet author(item: FeedItem<TournamentVideo, HomeArticle>)}
	{#if item.type === "article"}
		<ProfileLink
			userId={item.article.author.user_id}
			slug={item.article.author.slug}
			tab="articles"
			class={AUTHOR_LINK}>{item.article.author.display_name}</ProfileLink
		> &middot;
	{:else if "user_id" in item.video}
		<ProfileLink
			userId={item.video.user_id}
			slug={item.video.slug}
			class={AUTHOR_LINK}>{item.video.display_name}</ProfileLink
		> &middot;
	{:else if "uploader_name" in item.video}
		<!-- An uploader with no Per-Ankh account: their YouTube channel. -->
		<!-- eslint-disable svelte/no-navigation-without-resolve -->
		<a
			href={item.video.uploader_url}
			target="_blank"
			rel="noopener noreferrer"
			class={AUTHOR_LINK}>{item.video.uploader_name}</a
		>
		&middot;
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
	{/if}
{/snippet}

<Panel
	title="Videos and articles"
	action={signedIn
		? { label: "New article", onclick: create, disabled: creating }
		: undefined}
>
	{#if hasBoth}
		<SegmentedSwitch
			items={FILTERS}
			value={filter}
			onChange={(key) => (chosen = key)}
			ariaLabel="Show"
			borderShade="sunken"
			class="mb-3 w-fit"
		/>
	{/if}
	<ul class="flex flex-col gap-2">
		{#each rows as item (item.key)}
			{@const title =
				item.type === "video" ? item.video.title : item.article.title}
			{@const picture =
				item.type === "video"
					? item.video.thumbnail_url
					: item.article.image_url}
			<!-- `group` is what reveals the star on hover. -->
			<li
				class="group relative flex items-start gap-3 {HOME_ROW} transition duration-150 hover:shadow-lg"
			>
				{#if item.type === "video"}
					<!-- eslint-disable svelte/no-navigation-without-resolve -- an external watch URL; rel guards tabnabbing + referrer leakage -->
					<a
						href={item.video.url}
						target="_blank"
						rel="noopener noreferrer"
						class="absolute inset-0 z-10 rounded-lg"
						aria-label={title}
					></a>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
				{:else}
					<a
						href={resolve("/articles/[slug]", { slug: item.article.slug })}
						class="absolute inset-0 z-10 rounded-lg"
						aria-label={title}
					></a>
				{/if}

				{#if picture}
					<img
						src={picture}
						alt=""
						loading="lazy"
						class="aspect-video w-24 shrink-0 rounded object-cover"
					/>
				{:else}
					<div
						class="flex aspect-video w-24 shrink-0 items-center justify-center rounded bg-surface-sunken text-tan"
					>
						<svg
							xmlns="http://www.w3.org/2000/svg"
							class="h-5 w-5"
							fill="none"
							viewBox="0 0 24 24"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
							aria-hidden="true"
						>
							{#if item.type === "video"}
								<path d="M7 4.5v15l12-7.5z" />
							{:else}
								<!-- heroicons' open book -->
								<path
									d="M12 6.042A8.967 8.967 0 0 0 6 3.75c-1.052 0-2.062.18-3 .512v14.25A8.987 8.987 0 0 1 6 18c2.305 0 4.408.867 6 2.292m0-14.25a8.966 8.966 0 0 1 6-2.292c1.052 0 2.062.18 3 .512v14.25A8.987 8.987 0 0 0 18 18a8.967 8.967 0 0 0-6 2.292m0-14.25v14.25"
								/>
							{/if}
						</svg>
					</div>
				{/if}

				<div class="min-w-0 flex-1">
					<p class="line-clamp-2 {HOME_ROW_TITLE}">{title}</p>
					<p class={HOME_ROW_SUB}>
						{item.type === "video" ? "Video" : "Article"} &middot;
						{@render author(item)}
						{formatRelativeToNow(item.publishedAt, "local")}
					</p>
				</div>
				{#if item.type === "video"}
					<FeaturedStar video={item.video} />
				{/if}
			</li>
		{/each}
	</ul>
</Panel>
