<script lang="ts">
	// The home page's corpus stats, as one tray of cards: which nations get
	// played, which family class holds the capital and which leader archetype
	// starts the game.
	// Each is a raised card, as every home panel's rows are.
	import type { SpriteCategory } from "$lib/game-detail/helpers";
	import SpriteIcon from "$lib/game-detail/SpriteIcon.svelte";
	import type { StatListRow } from "$lib/home/home-stats";
	import Panel from "$lib/ui/Panel.svelte";
	import StatListInset from "./StatListInset.svelte";

	let {
		nationPickRate,
		capitalFamily,
		archetype,
	}: {
		nationPickRate: StatListRow[];
		capitalFamily: StatListRow[];
		archetype: StatListRow[];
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

<Panel title="Global stats">
	<!-- The columns follow the panel's own width. A card needs about 16rem: the
	     row's fixed rank and number columns take most of anything narrower. -->
	<div class="@container">
		<div class="grid gap-3 @[34rem]:grid-cols-2 @[52rem]:grid-cols-3">
			{#each sections as section (section.id)}
				<div class="rounded-lg bg-surface-raised p-3">
					<h3
						class="mb-2 flex items-center gap-1.5 text-sm font-semibold text-gray-200"
					>
						<span class="flex w-3.5 flex-none">
							<SpriteIcon
								category={section.icon.category}
								value={section.icon.value}
								size={LABEL_ICON_SIZE}
							/>
						</span>
						{section.label}
					</h3>
					<StatListInset rows={section.rows} />
				</div>
			{/each}
		</div>
	</div>
</Panel>
