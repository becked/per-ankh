<!--
	/stats before its load lands (#397): StatsHeader's title row and view tabs,
	then StatsView's category bar over two chart frames, at +page.svelte's
	proportions and with nothing from the bundle in it. The root layout shows it
	while a navigation to /stats is pending. It mirrors +page.svelte beside it,
	so a change to that page's outline belongs here too.
-->
<div class="flex-1 overflow-hidden px-4 pb-8 pt-4">
	<div class="mx-auto mb-4 flex max-w-screen-2xl flex-col gap-2">
		<div class="flex flex-wrap items-center justify-between gap-3">
			<span class="h-8 w-48 rounded bg-surface"></span>
			<div class="flex flex-wrap items-center gap-2">
				{#each { length: 3 }, i (i)}
					<span class="h-7 w-28 rounded bg-surface"></span>
				{/each}
			</div>
		</div>
		<span class="mx-auto h-8 w-48 rounded-lg bg-surface"></span>
	</div>

	<div class="mx-auto max-w-screen-2xl">
		<div
			class="mb-4 flex w-fit flex-wrap items-center gap-1 rounded-lg border border-surface bg-surface-sunken p-2 shadow-lg"
		>
			{#each { length: 12 }, i (i)}
				<span class="h-8 w-20 rounded bg-surface"></span>
			{/each}
		</div>
		<div class="px-4 pb-4">
			{#each { length: 2 }, i (i)}
				<div class="mb-6 h-[400px] rounded-lg bg-surface-raised"></div>
			{/each}
		</div>
	</div>
</div>
