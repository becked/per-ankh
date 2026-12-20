<script lang="ts">
	// The band at the top of /games: the featured tournament's latest game.
	// The Worker picks it (GET /v1/tournaments/:id/latest-game). Over the band:
	// the two players, each with their crest and Discord avatar and named in
	// their nation's colour, the winner first behind the achievement icon, then
	// the round, the map script and the turn count. Below them, the game's
	// momentum chart.
	// The game's map picture lies under all of it, and the text and the chart
	// each sit in PanelInset's `overArt="light"` box, so the map shows through
	// them too. The whole band opens the game, as a game card does
	// (RecentSaveCard.svelte).
	// GamesSkeleton.svelte (src/routes/games/) copies its outline, so a change
	// to it belongs there too.
	import { resolve } from "$app/paths";
	import Chart from "$lib/Chart.svelte";
	import { getCivilizationColor } from "$lib/config";
	import SpriteIcon from "$lib/game-detail/SpriteIcon.svelte";
	import { gameMapPictureUrl, type TournamentLatestGame } from "$lib/api-cloud";
	import { mapScriptLabel } from "$lib/map-settings";
	import {
		momentumSparklineOption,
		type MomentumSparklineSide,
	} from "$lib/momentum-sparkline";
	import { matchBracketLabel } from "$lib/tournament/bracket-label";
	import {
		matchSlotAvatarUrl,
		matchSlotDisplayName,
		matchSlotNation,
	} from "$lib/tournament/match-occupant";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";
	import PanelInset from "$lib/ui/PanelInset.svelte";
	import { nationName } from "$lib/utils/formatting";

	let { latest }: { latest: TournamentLatestGame } = $props();

	const match = $derived(latest.match);
	const game = $derived(latest.game);

	// Winner first. A completed match always names one.
	const sides = $derived.by(() => {
		const both = (["a", "b"] as const).map((side) => ({
			side,
			name: matchSlotDisplayName(match, side, {}) ?? "Unknown",
			avatarUrl: matchSlotAvatarUrl(match, side, {}),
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

<section
	class="relative mb-4 overflow-hidden rounded-lg bg-surface transition duration-150 hover:-translate-y-0.5 hover:shadow-lg"
>
	<!-- The whole map, cropped to the band. -->
	<img
		src={gameMapPictureUrl(game.game_id, latest.map_version)}
		alt=""
		decoding="async"
		class="absolute inset-0 h-full w-full object-cover"
	/>

	<!-- Stretched-link overlay: the whole band navigates to the game. It covers
	     the momentum chart too, so the chart's tooltip doesn't show here, as on
	     the game cards. -->
	<a
		href={resolve("/games/[id]", { id: game.game_id })}
		class="absolute inset-0 z-10 rounded-lg"
		aria-label={sides.map((s) => s.name).join(" vs ")}
	></a>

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
					<span class="flex items-center gap-1">
						{#if s.won}
							<SpriteIcon
								category="icons"
								value="ACHIEVEMENT"
								size={16}
								alt="Winner"
							/>
						{/if}
						<span class="flex w-4 flex-none">
							{#if s.nation}
								<SpriteIcon
									category="crests"
									value={s.nation}
									size={16}
									alt={nationName(s.nation)}
								/>
							{/if}
						</span>
						<PlayerAvatar avatarUrl={s.avatarUrl} size={16} />
						<span
							style:color={s.nation
								? getCivilizationColor(s.nation)
								: undefined}
						>
							{s.name}
						</span>
					</span>
				{/each}
			</div>

			<div class="mt-1 text-sm text-tan">{details.join(" · ")}</div>
		</PanelInset>
	</div>

	{#if momentum}
		<div class="relative px-5 pb-3 pt-2">
			<PanelInset overArt="light">
				<Chart option={momentumSparklineOption(momentum)} height="96px" />
			</PanelInset>
		</div>
	{/if}
</section>
