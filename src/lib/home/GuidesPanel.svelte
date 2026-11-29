<script lang="ts">
	// The home page's guides (issue #401): admin-featured guides first, then
	// the newest by first publish, in the order GET /v1/guides returns them.
	//
	// A new guide starts on the author's profile Guides tab, which also lists
	// their own guides, drafts included.
	import type { HomeGuide } from "$lib/api-cloud";
	import GuideCard from "$lib/guides/GuideCard.svelte";
	import Panel from "$lib/ui/Panel.svelte";

	let { guides }: { guides: HomeGuide[] } = $props();
</script>

<Panel title="Guides">
	<ul class="grid gap-3 sm:grid-cols-2">
		{#each guides as guide (guide.guide_id)}
			<li>
				<GuideCard {guide} />
			</li>
		{/each}
	</ul>
</Panel>
