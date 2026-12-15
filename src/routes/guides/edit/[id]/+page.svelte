<script lang="ts">
	import { resolve } from "$app/paths";
	import Breadcrumb from "$lib/Breadcrumb.svelte";
	import { GUIDE_COLUMN_CLASS } from "$lib/guides/classes";
	import { guideDisplayTitle } from "$lib/guides/content";
	import GuideEditor from "$lib/guides/GuideEditor.svelte";
	import { profileHref } from "$lib/utils/profile-href";
	import type { PageData } from "./$types";

	let { data }: { data: PageData } = $props();

	// The author's Guides tab. The author crumb opens it, and the editor links
	// to it from a draft and returns there after a delete.
	const guidesHref = $derived(profileHref(data.user, { tab: "guides" }));

	// Home › the author › this guide: the guide page's trail, with the author
	// being whoever is signed in.
	const crumbs = $derived([
		{ label: "Home", href: resolve("/") },
		{ label: data.user.display_name, href: guidesHref },
		{ label: guideDisplayTitle(data.guide.title) },
	]);
</script>

<main class="isolate flex flex-1 flex-col overflow-hidden">
	<div class="flex-1 overflow-y-auto px-4 pb-8 pt-4">
		<div class={GUIDE_COLUMN_CLASS}>
			<Breadcrumb {crumbs} class="mb-4" />
			<!-- Keyed on the guide, so moving between two guides' editors mounts a
			     fresh editor rather than carrying one guide's state into the next. -->
			{#key data.guide.guide_id}
				<GuideEditor guide={data.guide} {guidesHref} />
			{/key}
		</div>
	</div>
</main>
