<script lang="ts">
	// The T60 records inside the home stats panel: yield, holder, value. Each
	// row opens the game the record was set in, as the Records tab's rows do.
	import { resolve } from "$app/paths";
	import SpriteIcon from "$lib/game-detail/SpriteIcon.svelte";
	import type { RecordRow } from "$lib/home/home-stats";
	import { COARSE_TAP_TARGET } from "$lib/ui/classes";

	let { rows }: { rows: RecordRow[] } = $props();
</script>

<ol class="flex flex-col gap-1">
	{#each rows as row (row.key)}
		<li class="flex items-center gap-2 text-sm">
			<span class="flex w-3.5 flex-none">
				<SpriteIcon
					category="yields"
					value={row.yieldIcon}
					size={14}
					alt={row.label}
				/>
			</span>
			<span class="-ml-1 w-16 shrink-0 text-tan">{row.label}</span>
			<a
				href={resolve("/games/[id]", { id: row.gameId })}
				class="flex min-w-0 flex-1 items-center gap-1.5 text-gray-200 transition-colors hover:text-orange {COARSE_TAP_TARGET}"
			>
				<span class="flex w-3.5 flex-none">
					{#if row.nation}
						<SpriteIcon category="crests" value={row.nation} size={14} alt="" />
					{/if}
				</span>
				<span class="truncate">{row.holder}</span>
			</a>
			<span class="shrink-0 tabular-nums text-bright">{row.value}</span>
		</li>
	{/each}
</ol>
