<script lang="ts">
	// The band at the top of /games: the featured tournament's latest game.
	// The Worker picks it (GET /v1/tournaments/:id/latest-game). Over the band:
	// the two players with their crests, the winner first, then the round, the
	// map script, the victory type and the turn count, and the two ways into
	// the game. Below them, the game's momentum chart with a legend naming who
	// is ahead in each colour. The game's map picture lies under all of it, and
	// the text and the chart each sit in PanelInset's `overArt="light"` box,
	// so the map shows through them too.
	// GamesSkeleton.svelte (src/routes/games/) copies its outline, so a change
	// to it belongs there too.
	import { resolve } from "$app/paths";
	import Chart from "$lib/Chart.svelte";
	import SpriteIcon from "$lib/game-detail/SpriteIcon.svelte";
	import { gameMapPictureUrl, type TournamentLatestGame } from "$lib/api-cloud";
	import { mapScriptLabel } from "$lib/map-settings";
	import {
		momentumSideColor,
		momentumSparklineOption,
		type MomentumSparklineSide,
	} from "$lib/momentum-sparkline";
	import { matchBracketLabel } from "$lib/tournament/bracket-label";
	import {
		matchSlotDisplayName,
		matchSlotNation,
	} from "$lib/tournament/match-occupant";
	import { PRIMARY_BTN, SECONDARY_BTN } from "$lib/ui/classes";
	import PanelInset from "$lib/ui/PanelInset.svelte";
	import { formatEnum, nationName } from "$lib/utils/formatting";

	let { latest }: { latest: TournamentLatestGame } = $props();

	const match = $derived(latest.match);
	const game = $derived(latest.game);

	// Winner first. A completed match always names one.
	const sides = $derived.by(() => {
		const both = (["a", "b"] as const).map((side) => ({
			side,
			name: matchSlotDisplayName(match, side, {}) ?? "Unknown",
			nation: matchSlotNation(match, side),
			won:
				match.winner_slot_id !== null &&
				match.winner_slot_id ===
					(side === "a" ? match.slot_a_id : match.slot_b_id),
		}));
		return both[1].won ? [both[1], both[0]] : both;
	});

	const details = $derived(
		[
			[
				matchBracketLabel(latest.tournament, match),
				match.round_number != null ? `Round ${match.round_number}` : "",
			]
				.filter(Boolean)
				.join(" · "),
			mapScriptLabel(match.map_script ?? game.map_class),
			game.victory_type ? formatEnum(game.victory_type, "VICTORY_") : null,
			`${game.total_turns} turns`,
		].filter((d): d is string => Boolean(d)),
	);

	// The duel's two curves, in the order the card draws them: the uploader's
	// side first. Absent for a game the momentum model has not scored.
	const momentum = $derived.by((): MomentumSparklineSide[] | null => {
		const scored = [...game.players]
			.sort((a, b) => {
				if (a.is_uploader !== b.is_uploader) return a.is_uploader ? -1 : 1;
				return a.player_index - b.player_index;
			})
			.filter((p) => p.momentum_series.length > 0);
		return scored.length === 2 ? scored : null;
	});
</script>

<section class="relative mb-4 overflow-hidden rounded-lg bg-surface">
	<!-- The whole map, cropped to the band. -->
	<img
		src={gameMapPictureUrl(game.game_id, latest.map_version)}
		alt=""
		decoding="async"
		class="absolute inset-0 h-full w-full object-cover"
	/>

	<div class="relative px-5 py-4">
		<PanelInset overArt="light" class="w-fit">
			<div class="text-[11px] font-bold uppercase tracking-wide text-tan">
				Latest tournament game
			</div>

			<div
				class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xl font-bold text-gray-200"
			>
				{#each sides as s, i (s.side)}
					{#if i === 1}
						<span class="text-sm font-semibold text-tan">vs</span>
					{/if}
					<span class="flex items-center gap-2">
						<span class="flex w-5 flex-none">
							{#if s.nation}
								<SpriteIcon
									category="crests"
									value={s.nation}
									size={20}
									alt={nationName(s.nation)}
								/>
							{/if}
						</span>
						{s.name}
						{#if s.won}
							<SpriteIcon
								category="icons"
								value="ACHIEVEMENT_WIN"
								size={16}
								alt="Winner"
							/>
						{/if}
					</span>
				{/each}
			</div>

			<div class="mt-1 text-sm text-tan">{details.join(" · ")}</div>

			<div class="mt-3 flex flex-wrap gap-2">
				<a
					href={resolve("/games/[id]", { id: game.game_id })}
					class={PRIMARY_BTN}
				>
					Open game
				</a>
				<a
					href={resolve("/games/[id]/map", { id: game.game_id })}
					class={SECONDARY_BTN}
				>
					Open map
				</a>
			</div>
		</PanelInset>
	</div>

	{#if momentum}
		<div class="relative px-5 pb-3 pt-2">
			<PanelInset overArt="light">
				<Chart option={momentumSparklineOption(momentum)} height="96px" />
				<div class="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-tan">
					{#each momentum as side, i (side.player_name)}
						<span class="flex items-center gap-1.5">
							<span
								class="h-2.5 w-2.5 rounded-sm"
								style:background-color={momentumSideColor(
									side,
									i === 0 ? 0 : 1,
								)}
							></span>
							{side.player_name} ahead
						</span>
					{/each}
				</div>
			</PanelInset>
		</div>
	{/if}
</section>
