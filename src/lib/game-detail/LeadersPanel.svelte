<script lang="ts">
	// The leaders section at the top of the Families tab: each nation's
	// succession, then legitimacy over time. It renders nothing for a game with
	// no rulers (blobs from before 2.8.0 have none), so those games open
	// straight onto the family charts.
	import type {
		CharacterInfo,
		CharacterTraitInfo,
		PlayerGoalInfo,
	} from "$lib/parser/types";
	import type { PlayerHistory } from "$lib/types/PlayerHistory";
	import ChartContainer from "$lib/ChartContainer.svelte";
	import SpriteIcon from "./SpriteIcon.svelte";
	import LeaderCard from "./LeaderCard.svelte";
	import { nationName } from "$lib/utils/formatting";
	import { createLegitimacyChartOption, dynastyLeaders } from "./helpers";
	import type { DetailPlayer, Reign } from "./helpers";
	import type { TabBlocks } from "./tab-blocks";

	let {
		blocks,
		characters,
		characterTraits,
		playerGoals,
		playerHistory,
		players,
		totalTurns: gameTurns,
		legitimacyChartFilter = $bindable<Record<string, boolean>>({}),
	}: {
		blocks: TabBlocks<"families">;
		characters: CharacterInfo[];
		characterTraits: CharacterTraitInfo[];
		playerGoals: PlayerGoalInfo[];
		playerHistory: PlayerHistory[];
		players: DetailPlayer[];
		totalTurns: number;
		legitimacyChartFilter?: Record<string, boolean>;
	} = $props();

	const totalTurns = $derived(gameTurns || 1);
	const histByPlayer = $derived(
		new Map(playerHistory.map((ph) => [ph.player_id, ph])),
	);

	// ─── Indexes ──────────────────────────────────────────────────────
	// Keyed by character xml_id; plain records (not Maps) since they're rebuilt
	// each derivation and mutated in place during the group-by.
	const traitsByChar = $derived.by(() => {
		const groups: Record<number, CharacterTraitInfo[]> = {};
		for (const t of characterTraits) {
			(groups[t.character_xml_id] ??= []).push(t);
		}
		return groups;
	});

	const goalsByLeader = $derived.by(() => {
		const groups: Record<number, PlayerGoalInfo[]> = {};
		for (const g of playerGoals) {
			if (g.leader_character_xml_id == null) continue;
			(groups[g.leader_character_xml_id] ??= []).push(g);
		}
		return groups;
	});

	// Legitimacy at a given turn for a player, from the forward-filled history.
	// Clamps to the available range so reign-edge turns always resolve.
	function legitAt(playerId: number, turn: number): number | null {
		const hist = histByPlayer.get(playerId);
		if (!hist || hist.history.length === 0) return null;
		const h = hist.history;
		const t = Math.max(h[0].turn, Math.min(turn, h[h.length - 1].turn));
		return h.find((p) => p.turn === t)?.legitimacy ?? null;
	}

	type Dynasty = { player: DetailPlayer; reigns: Reign[] };

	// One dynasty per player that has at least one ruler. Reign window:
	// [accession, next accession ?? abdication ?? death ?? game end].
	const dynasties = $derived.by<Dynasty[]>(() => {
		const out: Dynasty[] = [];
		for (const player of players) {
			const rulers = dynastyLeaders(characters, player.playerId);
			if (rulers.length === 0) continue;

			const reigns: Reign[] = rulers.map((ruler, i) => {
				const start = ruler.became_leader_turn ?? 1;
				const next = rulers[i + 1];
				const end =
					next?.became_leader_turn ??
					ruler.abdicated_turn ??
					ruler.death_turn ??
					totalTurns;
				const legitStart = legitAt(player.playerId, start);
				const legitEnd = legitAt(player.playerId, end);
				return {
					ruler,
					start,
					end,
					years: Math.max(0, end - start),
					legitStart,
					legitEnd,
					netLegitimacy:
						legitStart != null && legitEnd != null
							? legitEnd - legitStart
							: null,
					traits: (traitsByChar[ruler.xml_id] ?? [])
						.slice()
						.sort((a, b) => a.acquired_turn - b.acquired_turn),
					ambitions: goalsByLeader[ruler.xml_id] ?? [],
				};
			});
			out.push({ player, reigns });
		}
		return out;
	});

	// ─── Legitimacy chart (relocated from the Events tab) ─────────────
	// Shared with the Orders tab, which plots the same series against the
	// orders it buys — see createLegitimacyChartOption.
	const legitimacyChartOption = $derived(
		createLegitimacyChartOption(
			playerHistory,
			players,
			blocks.legitimacy.title,
			legitimacyChartFilter,
		),
	);
</script>

{#if blocks.succession.shows}
	<!-- ─── Succession ─────────────────────────────────────────────── -->
	<div
		data-block={blocks.succession.anchor}
		class="mb-4 rounded-lg p-4"
		style="background-color: rgb(var(--color-surface));"
	>
		<h3 class="mb-3 text-base font-bold text-tan">{blocks.succession.title}</h3>
		<div class="flex flex-col gap-6">
			{#each dynasties as dynasty (dynasty.player.playerId)}
				<div>
					<!-- Nation name (colored), tight to the leader cards below it -->
					<div
						class="mb-1.5 flex items-center gap-1.5 text-sm font-bold"
						style="color: {dynasty.player.color};"
					>
						{#if dynasty.player.nation}
							<SpriteIcon
								category="crests"
								value={dynasty.player.nation}
								size={16}
								alt={nationName(dynasty.player.nation)}
							/>
						{/if}
						<span class="truncate">{dynasty.player.label}</span>
					</div>

					<!-- Compact leader cards; each opens its full detail in a popover -->
					<div class="flex flex-wrap gap-1.5">
						{#each dynasty.reigns as reign (reign.ruler.xml_id)}
							<LeaderCard {reign} player={dynasty.player} {totalTurns} />
						{/each}
					</div>
				</div>
			{/each}
		</div>
	</div>

	<!-- ─── Legitimacy chart ───────────────────────────────────────── -->
	{#if blocks.legitimacy.shows && legitimacyChartOption}
		<div
			data-block={blocks.legitimacy.anchor}
			class="mb-4 rounded-lg p-4"
			style="background-color: rgb(var(--color-surface));"
		>
			<ChartContainer
				option={legitimacyChartOption}
				height="400px"
				title={blocks.legitimacy.title}
			/>
		</div>
	{/if}
{/if}
