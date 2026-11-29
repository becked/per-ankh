<script lang="ts">
	import { resolve } from "$app/paths";
	import Breadcrumb from "$lib/Breadcrumb.svelte";
	import GuideEditor from "$lib/guides/GuideEditor.svelte";
	import type { PageData } from "./$types";

	let { data }: { data: PageData } = $props();

	const crumbs = $derived([
		{ label: "Home", href: resolve("/") },
		{ label: "Your guides", href: resolve("/guides/mine") },
		{ label: data.guide.title || "Untitled guide" },
	]);
</script>

<main class="isolate flex flex-1 flex-col overflow-hidden">
	<div class="flex-1 overflow-y-auto px-4 pb-8 pt-4">
		<div class="mx-auto max-w-3xl">
			<Breadcrumb {crumbs} class="mb-4" />
			<!-- Keyed on the guide, so moving between two guides' editors mounts a
			     fresh editor rather than carrying one guide's state into the next. -->
			{#key data.guide.guide_id}
				<GuideEditor guide={data.guide} />
			{/key}
		</div>
	</div>
</main>
