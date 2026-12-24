<script lang="ts">
	import { ARTICLE_COLUMN_CLASS } from "$lib/articles/classes";
	import ArticleEditor from "$lib/articles/ArticleEditor.svelte";
	import { profileHref } from "$lib/utils/profile-href";
	import type { PageData } from "./$types";

	let { data }: { data: PageData } = $props();

	// The author's Articles tab. The editor links to it from a draft and returns
	// there after a delete.
	const articlesHref = $derived(profileHref(data.user, { tab: "articles" }));
</script>

<main class="isolate flex flex-1 flex-col overflow-hidden">
	<div class="flex-1 overflow-y-auto px-4 pb-8 pt-4">
		<div class={ARTICLE_COLUMN_CLASS}>
			<!-- Keyed on the article, so moving between two articles' editors mounts a
			     fresh editor rather than carrying one article's state into the next. -->
			{#key data.article.article_id}
				<ArticleEditor article={data.article} {articlesHref} />
			{/key}
		</div>
	</div>
</main>
