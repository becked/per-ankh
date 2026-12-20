<script lang="ts">
	import PageLayout from "$lib/ui/PageLayout.svelte";
	import { phoneLayout } from "$lib/ui/phone-layout.svelte";

	// A phone shows one section card under the switch that picks it (#454).
	const phone = $derived(phoneLayout.current);
</script>

<!--
	A tournament before its load lands (#397): the [slug] layout's header row —
	title and status badge, view tabs, action cluster — over the overview's
	header card and two section cards, with nothing from the tournament in it.
	The root layout shows it while a navigation into a tournament is pending; a
	switch between its views keeps the real header and shows none. It mirrors
	+layout.svelte and +page.svelte beside it and
	$lib/tournament/TournamentHeader.svelte, so a change to their outline
	belongs here too.
-->
<div class="flex-1 overflow-hidden px-4 pb-8 pt-4">
	<PageLayout track="full">
		<div
			class="mb-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 lg:grid lg:grid-cols-[2fr_auto_1fr]"
		>
			<div class="flex items-center gap-3">
				<span class="h-5 w-56 rounded bg-surface"></span>
				<span class="h-5 w-24 rounded bg-surface"></span>
			</div>
			<span class="h-8 w-72 rounded-lg bg-surface"></span>
			<div class="flex items-center gap-2 lg:justify-self-end">
				<span class="h-7 w-20 rounded bg-surface"></span>
				<span class="h-7 w-7 rounded bg-surface"></span>
			</div>
		</div>

		<div class="mb-3 h-16 rounded-lg bg-surface"></div>
		{#if phone}
			<div class="mb-3 h-8 rounded-lg bg-surface"></div>
		{/if}
		{#each Array.from({ length: phone ? 1 : 2 }, (_, i) => i) as i (i)}
			<div class="mb-3 rounded-lg bg-surface p-4">
				<!-- 48px: the card's view toggle is 32px tall, and the row adds
				     py-2 around it. -->
				<div class="mb-3 h-12 rounded-lg bg-surface-raised"></div>
				<div class="h-64 rounded-lg bg-surface-raised"></div>
			</div>
		{/each}
	</PageLayout>
</div>
