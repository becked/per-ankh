<script lang="ts">
	// The floor for a pending navigation to a route with no skeleton of its own
	// (#397; see $lib/route-skeletons): a page-width column with a heading and a
	// panel, so the click is answered at once. It claims nothing about the page
	// it stands in for, which is why it is this plain.
	import PanelSkeleton from "$lib/ui/PanelSkeleton.svelte";
	import PageLayout from "$lib/ui/PageLayout.svelte";
</script>

<div class="flex-1 overflow-hidden px-4 pb-8 pt-4">
	<PageLayout>
		<span class="mb-4 block h-6 w-56 rounded bg-surface"></span>
		<PanelSkeleton>
			<div class="h-80 rounded-lg bg-surface-deep"></div>
		</PanelSkeleton>
	</PageLayout>
</div>
