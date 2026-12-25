<script lang="ts">
	// The home page's corpus stats, as one tray of cards: which nations get
	// played, which family class holds the capital, which leader archetype
	// starts the game and, when given, who holds the per-turn records at T60.
	// Each is a raised card, as every home panel's rows are.
	import type { SpriteCategory } from "$lib/game-detail/helpers";
	import SpriteIcon from "$lib/game-detail/SpriteIcon.svelte";
	import type { RecordRow, StatListRow } from "$lib/home/home-stats";
	import Panel from "$lib/ui/Panel.svelte";
	import RecordListInset from "./RecordListInset.svelte";
	import StatListInset from "./StatListInset.svelte";

	let {
		nationPickRate,
		capitalFamily,
		archetype,
		records,
	}: {
		nationPickRate: StatListRow[];
		capitalFamily: StatListRow[];
		archetype: StatListRow[];
		// Empty leaves the card out.
		records: RecordRow[];
	} = $props();

	// The label's glyph — the game's own art for what the list ranks, in the
	// same descriptor shape the rows carry.
	const LABEL_ICON_SIZE = 14;

	const sections: Array<{
		id: string;
		label: string;
		icon: { category: SpriteCategory; value: string };
		rows: StatListRow[];
	}> = $derived([
		{
			id: "nations",
			label: "Nations",
			icon: { category: "icons", value: "TRIBES" },
			rows: nationPickRate,
		},
		{
			id: "capital-family",
			label: "Starting Family",
			icon: { category: "icons", value: "RELATIONSHIPS" },
			rows: capitalFamily,
		},
		{
			id: "starting-leader",
			label: "Starting Leader",
			icon: { category: "icons", value: "CHARACTERS" },
			rows: archetype,
		},
	]);
</script>

{#snippet heading(
	label: string,
	icon: { category: SpriteCategory; value: string },
)}
	<h3
		class="mb-2 flex items-center gap-1.5 text-sm font-semibold text-gray-200"
	>
		<span class="flex w-3.5 flex-none">
			<SpriteIcon
				category={icon.category}
				value={icon.value}
				size={LABEL_ICON_SIZE}
			/>
		</span>
		{label}
	</h3>
{/snippet}

<Panel title="Global stats">
	<!-- The columns follow the panel's own width, because it fills the page in
	     one layout and half of it in another. A card needs about 16rem: the
	     row's fixed rank and number columns take most of anything narrower. -->
	<div class="@container">
		<div
			class="grid gap-3 @[34rem]:grid-cols-2 {records.length > 0
				? '@[70rem]:grid-cols-4'
				: '@[52rem]:grid-cols-3'}"
		>
			{#each sections as section (section.id)}
				<div class="rounded-lg bg-surface-raised p-3">
					{@render heading(section.label, section.icon)}
					<StatListInset rows={section.rows} />
				</div>
			{/each}
			{#if records.length > 0}
				<div class="rounded-lg bg-surface-raised p-3">
					{@render heading("Per Turn at T60", {
						category: "icons",
						value: "TURN",
					})}
					<RecordListInset rows={records} />
				</div>
			{/if}
		</div>
	</div>
</Panel>
