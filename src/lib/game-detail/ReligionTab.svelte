<script lang="ts">
	// Religion tab: one card per founded religion, then one opinion chart per
	// nation.
	//
	// The cards say where each religion ended up at the save's last turn. The
	// save keeps no spread history: RELIGION_SPREAD is not a permanent log
	// (`Player.isPermanentGameLog`, Player.cs:15765), so it survives only in
	// the last turns' TurnLogList. The opinion history is stored per player, so
	// its chart is per nation, not on a card.
	import type { ChartOption } from "$lib/echarts";
	import type { CityStatistics } from "$lib/types/CityStatistics";
	import type { GameReligion } from "$lib/types/GameReligion";
	import type {
		CharacterInfo,
		FamilyInfo,
		ReligionOpinionEntry,
	} from "$lib/parser/types";
	import { RELIGION_WORLD_CLASS } from "$lib/generated/character-opinion";
	import { getSeriesColor } from "$lib/config";
	import ChartContainer from "$lib/ChartContainer.svelte";
	import { cityName, formatEnum, religionName } from "$lib/utils/formatting";
	import {
		type DetailPlayer,
		cityOwner,
		familyCrestKey,
		nationCrest,
		opinionChartOption,
		opinionSeries,
		orderPlayersLeadFirst,
		rulerName,
	} from "./helpers";
	import {
		religionCityGroups,
		religionFamilyGroups,
		theologyRows,
	} from "./religion";
	import SpriteIcon from "./SpriteIcon.svelte";

	let {
		players,
		gameReligions,
		cityStatistics,
		characters = [],
		families = [],
		religionOpinionHistory = [],
		totalTurns,
		leadPlayerId = null,
	}: {
		players: DetailPlayer[];
		gameReligions: GameReligion[];
		cityStatistics: CityStatistics;
		characters?: CharacterInfo[];
		families?: FamilyInfo[];
		religionOpinionHistory?: ReligionOpinionEntry[];
		totalTurns: number;
		// The seat to lead with, resolved by `leadPlayerId` (helpers.ts).
		leadPlayerId?: number | null;
	} = $props();

	const orderedPlayers = $derived(orderPlayersLeadFirst(players, leadPlayerId));
	const playerById = $derived(new Map(players.map((p) => [p.playerId, p])));
	const playerOrder = $derived(orderedPlayers.map((p) => p.playerId));

	const theologyName = (theology: string): string =>
		formatEnum(theology, "THEOLOGY_");

	function founder(religion: GameReligion): {
		label: string;
		nation: string | null;
		color: string | null;
	} | null {
		const player =
			religion.founder_player_xml_id != null
				? playerById.get(religion.founder_player_xml_id)
				: undefined;
		if (player) {
			return {
				label: player.label,
				nation: player.nation,
				color: player.color,
			};
		}
		if (religion.founder_nation == null) return null;
		const owner = cityOwner(religion.founder_nation, null);
		return { label: owner.label, nation: owner.crestKey, color: owner.color };
	}

	const cityById = $derived(
		new Map(cityStatistics.cities.map((c) => [c.city_id, c])),
	);
	const characterById = $derived(new Map(characters.map((c) => [c.xml_id, c])));

	// The head, in the three states the blob can hold: undefined on a blob from
	// before the field, null for a religion nobody heads, and an id otherwise.
	function headLabel(
		religion: GameReligion,
	): { text: string; empty: boolean } | null {
		const id = religion.head_character_xml_id;
		if (id === undefined) return null;
		if (id === null) return { text: "None", empty: true };
		const head = characterById.get(id);
		const name = head && rulerName(head);
		return name
			? { text: name, empty: false }
			: { text: "Unknown", empty: true };
	}

	type Card = {
		religion: GameReligion;
		founder: ReturnType<typeof founder>;
		holyCity: string | null;
		head: ReturnType<typeof headLabel>;
		theologies: ReturnType<typeof theologyRows>;
		showTheologies: boolean;
		cityGroups: ReturnType<typeof religionCityGroups>;
		stateOf: DetailPlayer[];
		adoptions: { player: DetailPlayer; count: number }[];
		familyGroups: {
			playerId: number;
			player: DetailPlayer | undefined;
			families: { family: string; crest: string | null }[];
		}[];
	};

	const cards = $derived<Card[]>(
		gameReligions.map((religion) => {
			const name = religion.religion_name;
			const holy =
				religion.holy_city_xml_id != null
					? cityById.get(religion.holy_city_xml_id)
					: undefined;
			const cityGroups = religionCityGroups(
				name,
				cityStatistics.cities,
				playerOrder,
			);
			const worldClass = RELIGION_WORLD_CLASS[name];
			const theologies = theologyRows(religion);
			const stateOf = orderedPlayers.filter((p) => p.state_religion === name);
			return {
				religion,
				founder: founder(religion),
				holyCity: holy ? cityName(holy.city_name) : null,
				head: headLabel(religion),
				theologies,
				// A pagan religion can't establish a theology
				// (`Game.canEstablishTheology`, Game.cs:13771), and the game's
				// religion panel leaves the list off for one
				// (`ClientUI.updateReligionSelection`). One that holds theologies
				// anyway still lists them.
				showTheologies: theologies.length > 0 || worldClass !== "pagan",
				cityGroups,
				stateOf,
				// The count includes the first adoption
				// (`Player.makeStateReligion`, Player.cs:7954), so 0 or 1 says
				// nothing the Nations row doesn't.
				adoptions: stateOf
					.map((player) => ({
						player,
						count: player.state_religion_change_count ?? 0,
					}))
					.filter((a) => a.count >= 2),
				familyGroups: religionFamilyGroups(name, families, playerOrder).map(
					(g) => ({
						playerId: g.playerId,
						player: playerById.get(g.playerId),
						families: g.families.map((f) => ({
							family: f.family_name,
							crest: familyCrestKey(f.family_name, f.family_class),
						})),
					}),
				),
			};
		}),
	);

	// ─── Opinion over time ────────────────────────────────────────────
	// Some saves hold opinion rows for a religion nobody founded, though
	// `Player.updateHistoryRates` (Player.cs:17243) now records a founded
	// religion only. The charts draw the religions that have a card.
	const cardReligions = $derived(
		new Set(gameReligions.map((r) => r.religion_name)),
	);
	const opinions = $derived(
		opinionSeries(
			religionOpinionHistory.filter((row) =>
				cardReligions.has(row.religion_name),
			),
			(row) => row.religion_name,
			orderedPlayers,
			totalTurns,
		),
	);

	// A religion keeps its colour across every nation's chart, in the cards'
	// order.
	const religionColor = $derived(
		new Map(gameReligions.map((r, i) => [r.religion_name, getSeriesColor(i)])),
	);

	function opinionChartFor(player: DetailPlayer): ChartOption | null {
		const mine = opinions.filter((s) => s.playerId === player.playerId);
		if (mine.length === 0) return null;
		return opinionChartOption(
			player,
			"religion",
			mine.map((s) => ({
				name: religionName(s.key),
				color: religionColor.get(s.key),
				points: s.points,
			})),
			totalTurns,
		);
	}

	const opinionCharts = $derived(
		orderedPlayers
			.map((player) => ({ player, option: opinionChartFor(player) }))
			.filter(
				(c): c is { player: DetailPlayer; option: ChartOption } =>
					c.option != null,
			),
	);

	function hasCrest(nation: string | null): nation is string {
		return nationCrest(nation) != null;
	}
</script>

{#snippet playerName(
	label: string,
	nation: string | null,
	color: string | null,
)}
	<span
		class="inline-flex items-center gap-1 font-bold"
		style="color: {color ?? 'rgb(var(--color-tan))'};"
	>
		{#if hasCrest(nation)}
			<span class="flex w-3 flex-none">
				<SpriteIcon category="crests" value={nation} size={12} alt="" />
			</span>
		{/if}
		{label}
	</span>
{/snippet}

{#snippet emptyValue(text: string)}
	<span class="font-normal italic text-gray-400">{text}</span>
{/snippet}

{#if gameReligions.length === 0}
	<p class="p-8 text-center italic text-tan">
		No religions founded in this game
	</p>
{:else}
	<div class="mb-4 grid items-start gap-4 lg:grid-cols-2">
		{#each cards as card (card.religion.religion_name)}
			{@const name = card.religion.religion_name}
			<section class="rounded-lg bg-surface p-4">
				<h2 class="mb-3 flex items-center gap-2 text-lg font-bold text-bright">
					<span class="flex w-6 flex-none">
						<SpriteIcon
							category="religions"
							value={name}
							size={24}
							alt={religionName(name)}
						/>
					</span>
					{religionName(name)}
				</h2>

				<dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
					<dt class="font-bold text-gray-400">Founded</dt>
					<dd
						class="flex flex-wrap items-center gap-x-1 font-medium text-bright"
					>
						{#if card.religion.founded_turn != null}
							<span>Turn {card.religion.founded_turn}</span>
						{:else}
							{@render emptyValue("Unknown")}
						{/if}
						{#if card.founder}
							<span>by</span>
							{@render playerName(
								card.founder.label,
								card.founder.nation,
								card.founder.color,
							)}
						{/if}
					</dd>

					{#if card.holyCity}
						<dt class="font-bold text-gray-400">Holy city</dt>
						<dd class="font-medium text-bright">{card.holyCity}</dd>
					{/if}

					{#if card.head}
						<dt class="font-bold text-gray-400">Religion head</dt>
						<dd class="font-medium text-bright">
							{#if card.head.empty}
								{@render emptyValue(card.head.text)}
							{:else}
								{card.head.text}
							{/if}
						</dd>
					{/if}

					<dt class="font-bold text-gray-400">Nations</dt>
					<dd
						class="flex flex-wrap items-center gap-x-3 font-medium text-bright"
					>
						{#each card.stateOf as p (p.playerId)}
							{@render playerName(p.label, p.nation, p.color)}
						{:else}
							{@render emptyValue("None")}
						{/each}
					</dd>

					{#if card.adoptions.length > 0}
						<dt class="font-bold text-gray-400">State religions adopted</dt>
						<dd
							class="flex flex-wrap items-center gap-x-3 font-medium text-bright"
						>
							{#each card.adoptions as a (a.player.playerId)}
								<span class="inline-flex items-center gap-1">
									{@render playerName(
										a.player.label,
										a.player.nation,
										a.player.color,
									)}
									<span>{a.count}</span>
								</span>
							{/each}
						</dd>
					{/if}

					{#if card.familyGroups.length > 0}
						<dt class="font-bold text-gray-400">Families</dt>
						<dd class="font-medium text-bright">
							<ul class="space-y-0.5">
								{#each card.familyGroups as g (g.playerId)}
									<li class="flex flex-wrap items-center gap-x-2">
										{#if g.player && players.length > 1}
											{@render playerName(
												g.player.label,
												g.player.nation,
												g.player.color,
											)}
										{/if}
										{#each g.families as f (f.family)}
											<span class="inline-flex items-center gap-1">
												{#if f.crest}
													<span class="flex w-3 flex-none">
														<SpriteIcon
															category="crests"
															value={f.crest}
															size={12}
															alt=""
														/>
													</span>
												{/if}
												{formatEnum(f.family, "FAMILY_")}
											</span>
										{/each}
									</li>
								{/each}
							</ul>
						</dd>
					{/if}

					{#if card.showTheologies}
						<dt class="font-bold text-gray-400">Theologies</dt>
						<dd class="font-medium text-bright">
							{#if card.theologies.length === 0}
								{@render emptyValue("None")}
							{:else}
								<ul class="space-y-0.5">
									{#each card.theologies as t (`${t.theology}|${t.turn}`)}
										<li
											class="flex flex-wrap items-center gap-x-1.5"
											class:text-muted={t.replaced}
										>
											<span class="inline-flex items-center gap-1">
												<span class="flex w-3 flex-none">
													<SpriteIcon
														category="theology"
														value={t.theology}
														size={12}
														alt=""
													/>
												</span>
												{theologyName(t.theology)}
											</span>
											{#if t.turn != null}
												<span class="text-tan">Turn {t.turn}</span>
											{/if}
											{#if t.playerId != null}
												{@const p = playerById.get(t.playerId)}
												{#if p}
													{@render playerName(p.label, p.nation, p.color)}
												{/if}
											{/if}
											{#if t.replaced}
												<span class="italic text-tan">Replaced</span>
											{/if}
										</li>
									{/each}
								</ul>
							{/if}
						</dd>
					{/if}

					<dt class="font-bold text-gray-400">Cities</dt>
					<dd class="font-medium text-bright">
						{#if card.cityGroups.length === 0}
							{@render emptyValue("None")}
						{:else}
							<ul class="space-y-0.5">
								{#each card.cityGroups as g (`${g.playerId}|${g.tribe}|${g.nation}`)}
									{@const p =
										g.playerId != null ? playerById.get(g.playerId) : undefined}
									{@const owner = cityOwner(g.nation, g.tribe)}
									<li class="flex flex-wrap items-center gap-x-2">
										{@render playerName(
											p?.label ?? owner.label,
											p?.nation ?? owner.crestKey,
											p?.color ?? owner.color,
										)}
										<span>
											{g.cities.map((c) => cityName(c.city_name)).join(", ")}
										</span>
									</li>
								{/each}
							</ul>
						{/if}
					</dd>
				</dl>
			</section>
		{/each}
	</div>

	{#if opinionCharts.length > 0}
		<div class="grid items-start gap-4 lg:grid-cols-2">
			{#each opinionCharts as { player, option } (player.playerId)}
				<section class="rounded-lg bg-surface p-4">
					<ChartContainer
						{option}
						height="320px"
						title="{player.label} — religion opinion"
					/>
				</section>
			{/each}
		</div>
	{/if}
{/if}
