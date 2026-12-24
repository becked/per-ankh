<script lang="ts">
	// The home page's articles (issue #401): admin-featured articles first, then
	// the newest by first publish, in the order GET /v1/articles returns them.
	//
	// A new article starts on the author's profile Articles tab, which also lists
	// their own articles, drafts included.
	import type { HomeArticle } from "$lib/api-cloud";
	import ArticleCard from "$lib/articles/ArticleCard.svelte";
	import Panel from "$lib/ui/Panel.svelte";

	let { articles }: { articles: HomeArticle[] } = $props();
</script>

<Panel title="Articles">
	<ul class="grid gap-3 sm:grid-cols-2">
		{#each articles as article (article.article_id)}
			<li>
				<ArticleCard {article} />
			</li>
		{/each}
	</ul>
</Panel>
