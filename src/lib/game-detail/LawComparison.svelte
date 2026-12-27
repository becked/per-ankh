<script lang="ts">
	// Every law at the turn each player first adopted it.
	import type { LawAdoptionHistory } from "$lib/types/LawAdoptionHistory";
	import { formatEnum } from "$lib/utils/formatting";
	import TurnComparison from "./TurnComparison.svelte";
	import type { TabBlock } from "./tab-blocks";
	import { type DetailPlayer, lawAdoptions } from "./helpers";

	let {
		block,
		players,
		lawAdoptionHistory,
	}: {
		block: TabBlock;
		players: DetailPlayer[];
		lawAdoptionHistory: LawAdoptionHistory[];
	} = $props();

	const events = $derived(
		lawAdoptions(lawAdoptionHistory).map((l) => ({
			player_id: l.player_id,
			nation: l.nation,
			id: l.law,
			turn: l.adopted_turn,
		})),
	);
</script>

<TurnComparison
	{block}
	{players}
	{events}
	iconCategory="laws"
	labelOf={(law) => formatEnum(law, "LAW_")}
	ownersHeading="Adopted by"
/>
