<script lang="ts">
	import type { PlayerTech } from "$lib/types/PlayerTech";
	import type { TechDiscoveryHistory } from "$lib/types/TechDiscoveryHistory";
	import { formatEnum } from "$lib/utils/formatting";
	import { TECH_LAWS } from "$lib/generated/science-yields";
	import SpriteIcon from "./SpriteIcon.svelte";
	import TurnComparison from "./TurnComparison.svelte";
	import type { TabBlock } from "./tab-blocks";
	import {
		type DetailPlayer,
		findByPlayer,
		buildOwttUrl,
		techName,
	} from "./helpers";

	// Every tech at the turn each player completed it. A bonus-card tech is
	// always gray. A trailing law icon marks a tech that unlocks a law pair.
	let {
		block,
		players,
		completedTechs,
		techDiscoveryHistory,
	}: {
		block: TabBlock;
		// Uploader-first ordered (the caller applies the shared rule).
		players: DetailPlayer[];
		completedTechs: PlayerTech[];
		// Research order feeding each player's tech-tree planner deep link.
		techDiscoveryHistory: TechDiscoveryHistory[];
	} = $props();

	const isBonus = (tech: string): boolean => tech.includes("_BONUS");

	const events = $derived(
		completedTechs.map((t) => ({
			player_id: t.player_id,
			nation: t.nation,
			id: t.tech,
			turn: t.completed_turn,
		})),
	);

	// Planner deep link per player (their full research order).
	const plannerUrls = $derived(
		players.map((player) =>
			buildOwttUrl(
				player.nation,
				findByPlayer(
					techDiscoveryHistory,
					player,
					(h) => h.player_id,
					(h) => h.nation,
				)?.data ?? [],
			),
		),
	);
</script>

{#snippet plannerLink(i: number)}
	{#if plannerUrls[i]}
		<!-- External planner link (not an app route), so resolve()
									     doesn't apply; rel guards tabnabbing + referrer leakage. -->
		<!-- eslint-disable svelte/no-navigation-without-resolve -->
		<a
			href={plannerUrls[i]}
			target="_blank"
			rel="noopener noreferrer"
			class="inline-flex items-center gap-1 whitespace-nowrap pl-5 text-[10px] font-normal text-tan hover:underline"
			title="Open {players[i]
				.label}'s full research order in the tech-tree planner"
		>
			Show tech path
			<!-- External-link glyph (heroicons), sized to the text -->
			<svg
				xmlns="http://www.w3.org/2000/svg"
				class="h-3 w-3"
				fill="none"
				viewBox="0 0 24 24"
				stroke="currentColor"
				stroke-width="2"
				aria-hidden="true"
			>
				<path
					stroke-linecap="round"
					stroke-linejoin="round"
					d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"
				/>
			</svg>
		</a>
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
	{/if}
{/snippet}

{#snippet lawMark(tech: string)}
	{#if TECH_LAWS[tech]?.length}
		<SpriteIcon category="icons" value="LAWS" size={12} alt="unlocks a law" />
	{/if}
{/snippet}

{#snippet techDetails(tech: string)}
	{@const laws = TECH_LAWS[tech] ?? []}
	{#if laws.length > 0}
		<div class="flex items-center gap-1 text-gray-400">
			<SpriteIcon category="icons" value="LAWS" size={12} alt="" />
			Unlocks {laws.map((l) => formatEnum(l, "LAW_")).join(" / ")}
		</div>
	{/if}
	{#if isBonus(tech)}
		<div class="text-gray-400">Bonus card</div>
	{/if}
{/snippet}

<TurnComparison
	{block}
	{players}
	{events}
	iconCategory="techs"
	labelOf={techName}
	ownersHeading="Researched by"
	isMuted={isBonus}
	headerExtra={plannerLink}
	mark={lawMark}
	details={techDetails}
/>
