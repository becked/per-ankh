<script lang="ts">
	// One game as a full-width band, such as the featured tournament's latest
	// game at the top of /games and the viewer's latest save on home.
	//
	// Over the band: the two players, each with their crest and named in their
	// nation's colour, the winner first behind the achievement icon, then a line
	// of details. A game with no two sides to name shows its title. Below them,
	// the game's momentum chart, when it has one. $lib/games/featured-band builds
	// `sides` and `details` from each payload.
	// The game's map picture lies under all of it, and the text and the chart
	// each sit in PanelInset's `overArt` box, so the map shows through them too.
	// The whole band opens the game, as a game card does (RecentSaveCard.svelte).
	// GamesSkeleton.svelte (src/routes/games/) copies its outline, so a change
	// to it belongs there too.
	import { resolve } from "$app/paths";
	import Chart from "$lib/Chart.svelte";
	import { getCivilizationColor } from "$lib/config";
	import SpriteIcon from "$lib/game-detail/SpriteIcon.svelte";
	import type { BandSide } from "$lib/games/featured-band";
	import { gameMapPictureUrl, type PublicRecentGame } from "$lib/api-cloud";
	import {
		momentumSides,
		momentumSparklineOption,
	} from "$lib/momentum-sparkline";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";
	import PanelInset from "$lib/ui/PanelInset.svelte";
	import { formatStoredGameTitle, nationName } from "$lib/utils/formatting";

	let {
		heading,
		sides,
		details,
		game,
		mapVersion,
		class: className = "",
	}: {
		heading: string;
		sides: BandSide[];
		details: string[];
		game: PublicRecentGame;
		// The game's `updated_at`, for gameMapPictureUrl.
		mapVersion: string;
		class?: string;
	} = $props();

	const title = $derived(formatStoredGameTitle(game));
	const momentum = $derived(momentumSides(game.players));
</script>

<section
	class="relative flex flex-col overflow-hidden rounded-lg bg-surface transition duration-150 hover:shadow-lg {className}"
>
	<!-- The whole map, cropped to the band. -->
	<img
		src={gameMapPictureUrl(game.game_id, mapVersion)}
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
		aria-label={sides.length > 0
			? sides.map((s) => s.name).join(" vs ")
			: title}
	></a>

	<div class="relative px-5 py-4">
		<PanelInset overArt class="w-fit">
			<h2 class="text-[11px] font-bold uppercase tracking-wide text-tan">
				{heading}
			</h2>

			<div
				class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xl font-bold text-gray-200"
			>
				{#each sides as s, i (s.key)}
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
						{#if s.avatarUrl !== undefined}
							<PlayerAvatar avatarUrl={s.avatarUrl} size={16} />
						{/if}
						<span
							style:color={s.nation
								? getCivilizationColor(s.nation)
								: undefined}
						>
							{s.name}
						</span>
					</span>
				{:else}
					{title}
				{/each}
			</div>

			<div class="mt-1 text-sm text-tan">{details.join(" · ")}</div>
		</PanelInset>
	</div>

	{#if momentum}
		<!-- `mt-auto` keeps the chart at the foot of a band stretched to the height
		     of the panel beside it, with the map showing between. -->
		<div class="relative mt-auto px-5 pb-3 pt-2">
			<PanelInset overArt>
				<Chart option={momentumSparklineOption(momentum)} height="96px" />
			</PanelInset>
		</div>
	{/if}
</section>
