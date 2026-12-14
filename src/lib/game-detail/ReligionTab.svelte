<script lang="ts">
	// Religion tab: one card per founded religion, then one block per nation.
	//
	// The cards say where each religion ended up at the save's last turn. The
	// save keeps no spread history: RELIGION_SPREAD is not a permanent log, so
	// it survives only in the last turns' TurnLogList. The opinion history is
	// stored per player, so its chart sits on the nation block, not on a card.
	import { SvelteSet } from "svelte/reactivity";
	import type { ChartOption } from "$lib/echarts";
	import type { CityStatistics } from "$lib/types/CityStatistics";
	import type { GameReligion } from "$lib/types/GameReligion";
	import type {
		CharacterInfo,
		FamilyInfo,
		ReligionOpinionEntry,
	} from "$lib/parser/types";
	import { RELIGION_WORLD_CLASS } from "$lib/generated/character-opinion";
	import { CHART_THEME, TURN_AXIS_POINTER, getSeriesColor } from "$lib/config";
	import ChartContainer from "$lib/ChartContainer.svelte";
	import { cityName, formatEnum, plural } from "$lib/utils/formatting";
	import {
		type DetailPlayer,
		cityOwner,
		getSpritePath,
		opinionSeries,
		orderPlayersLeadFirst,
		rulerName,
	} from "./helpers";
	import { religionCityGroups, theologyRows } from "./religion";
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

	const religionName = (religion: string): string =>
		formatEnum(religion, "RELIGION_");
	const theologyName = (theology: string): string =>
		formatEnum(theology, "THEOLOGY_");

	// `Game.isWorldReligion` / `isPaganReligion` (Game.cs:5770), baked.
	const KIND_LABEL: Record<string, string> = {
		world: "World religion",
		pagan: "Pagan religion",
	};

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
	function headLabel(religion: GameReligion): string | null {
		const id = religion.head_character_xml_id;
		if (id === undefined) return null;
		if (id === null) return "None";
		const head = characterById.get(id);
		return (head && rulerName(head)) || "Unknown";
	}

	type Card = {
		religion: GameReligion;
		kind: string | null;
		founder: ReturnType<typeof founder>;
		holyCity: string | null;
		head: string | null;
		theologies: ReturnType<typeof theologyRows>;
		cityGroups: ReturnType<typeof religionCityGroups>;
		cityCount: number;
		stateOf: DetailPlayer[];
		followers: { family: string; player: DetailPlayer | undefined }[];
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
			return {
				religion,
				kind: KIND_LABEL[RELIGION_WORLD_CLASS[name] ?? ""] ?? null,
				founder: founder(religion),
				holyCity: holy ? cityName(holy.city_name) : null,
				head: headLabel(religion),
				theologies: theologyRows(religion),
				cityGroups,
				cityCount: cityGroups.reduce((n, g) => n + g.cities.length, 0),
				stateOf: orderedPlayers.filter((p) => p.state_religion === name),
				followers: families
					.filter((f) => f.religion === name)
					.map((f) => ({
						family: f.family_name,
						player: playerById.get(f.player_xml_id),
					})),
			};
		}),
	);

	// The cards whose city list is open.
	const expanded = new SvelteSet<string>();
	function toggle(religion: string): void {
		if (expanded.has(religion)) expanded.delete(religion);
		else expanded.add(religion);
	}

	// ─── Opinion over time ────────────────────────────────────────────
	const opinions = $derived(
		opinionSeries(
			religionOpinionHistory,
			(row) => row.religion_name,
			orderedPlayers,
			totalTurns,
		),
	);

	// One colour per religion across every nation's chart, in founding order,
	// then any religion a nation has an opinion of that was never founded.
	const religionColor = $derived.by(() => {
		const order = [
			...gameReligions.map((r) => r.religion_name),
			...[...new Set(opinions.map((s) => s.key))].sort(),
		];
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local, not reactive state
		const out = new Map<string, string>();
		for (const religion of order) {
			if (!out.has(religion)) out.set(religion, getSeriesColor(out.size));
		}
		return out;
	});

	function opinionChartFor(player: DetailPlayer): ChartOption | null {
		const mine = opinions.filter((s) => s.playerId === player.playerId);
		if (mine.length === 0) return null;
		return {
			...CHART_THEME,
			title: { ...CHART_THEME.title, text: "Religion opinion" },
			legend: {
				show: true,
				bottom: 0,
				textStyle: { color: "#FFFFFF", fontSize: 11 },
			},
			tooltip: { ...CHART_THEME.tooltip, axisPointer: TURN_AXIS_POINTER },
			grid: { left: 56, right: 32, top: 48, bottom: 64 },
			xAxis: {
				type: "value",
				name: "Turn",
				nameLocation: "middle",
				nameGap: 26,
				min: 0,
				max: totalTurns,
				minInterval: 1,
				splitLine: { show: false },
			},
			yAxis: {
				type: "value",
				name: "Opinion",
				nameLocation: "middle",
				nameGap: 38,
			},
			series: mine.map((s) => ({
				name: religionName(s.key),
				type: "line" as const,
				data: s.points,
				// No symbol, as on the family opinion chart: the legend draws the
				// series symbol too, and the line colour is the whole key.
				symbol: "none" as const,
				lineStyle: { width: 2 },
				itemStyle: { color: religionColor.get(s.key) },
			})),
		} as ChartOption;
	}

	const nations = $derived(
		orderedPlayers.map((player) => ({
			player,
			option: opinionChartFor(player),
		})),
	);

	function hasCrest(nation: string | null): nation is string {
		return nation != null && getSpritePath("crests", nation) != null;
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
			<span class="flex w-3.5 flex-none">
				<SpriteIcon category="crests" value={nation} size={14} alt="" />
			</span>
		{/if}
		{label}
	</span>
{/snippet}

{#snippet religionLabel(religion: string)}
	<span class="inline-flex items-center gap-1">
		<span class="flex w-4 flex-none">
			<SpriteIcon category="religions" value={religion} size={16} alt="" />
		</span>
		{religionName(religion)}
	</span>
{/snippet}

{#if gameReligions.length === 0}
	<p class="p-8 text-center italic text-tan">
		No religion was founded in this game.
	</p>
{:else}
	<div class="mb-4 grid items-start gap-4 lg:grid-cols-2">
		{#each cards as card (card.religion.religion_name)}
			{@const name = card.religion.religion_name}
			<section class="rounded-lg bg-surface p-4">
				<h2 class="mb-3 flex items-center gap-2 text-lg font-bold text-bright">
					<span class="flex w-7 flex-none">
						<SpriteIcon
							category="religions"
							value={name}
							size={28}
							alt={religionName(name)}
						/>
					</span>
					{religionName(name)}
					{#if card.kind}
						<span class="text-xs font-normal text-tan">{card.kind}</span>
					{/if}
				</h2>

				<dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
					<dt class="font-bold text-gray-400">Founded</dt>
					<dd class="text-white">
						{#if card.religion.founded_turn != null}
							Turn {card.religion.founded_turn}
						{:else}
							Unknown
						{/if}
						{#if card.founder}
							by {@render playerName(
								card.founder.label,
								card.founder.nation,
								card.founder.color,
							)}
						{/if}
					</dd>

					{#if card.holyCity}
						<dt class="font-bold text-gray-400">Holy city</dt>
						<dd class="text-white">{card.holyCity}</dd>
					{/if}

					{#if card.head}
						<dt class="font-bold text-gray-400">Head</dt>
						<dd class="text-white">{card.head}</dd>
					{/if}

					<dt class="font-bold text-gray-400">State religion of</dt>
					<dd class="flex flex-wrap gap-x-3 text-white">
						{#each card.stateOf as p (p.playerId)}
							{@render playerName(p.label, p.nation, p.color)}
						{:else}
							<span class="text-tan">No nation</span>
						{/each}
					</dd>

					{#if card.followers.length > 0}
						<dt class="font-bold text-gray-400">Families</dt>
						<dd class="text-white">
							{#each card.followers as f, i (`${f.player?.playerId}|${f.family}`)}
								{formatEnum(
									f.family,
									"FAMILY_",
								)}{#if f.player && players.length > 1}
									<span class="text-tan"> ({f.player.label})</span>
								{/if}{#if i < card.followers.length - 1},&nbsp;{/if}
							{/each}
						</dd>
					{/if}
				</dl>

				<h3 class="mb-1 mt-3 text-sm font-bold text-gray-400">Theologies</h3>
				{#if card.theologies.length === 0}
					<p class="text-sm text-tan">None established</p>
				{:else}
					<ul class="space-y-1 text-sm">
						{#each card.theologies as t (`${t.theology}|${t.turn}`)}
							<li
								class="flex flex-wrap items-center gap-x-2 {t.replaced
									? 'text-muted'
									: 'text-white'}"
							>
								<span class="w-12 flex-none text-xs text-tan">
									{t.tier != null ? `Tier ${t.tier}` : ""}
								</span>
								<span class="inline-flex items-center gap-1">
									<span class="flex w-4 flex-none">
										<SpriteIcon
											category="theology"
											value={t.theology}
											size={16}
											alt=""
										/>
									</span>
									<span class:line-through={t.replaced}
										>{theologyName(t.theology)}</span
									>
								</span>
								{#if t.turn != null}
									<span class="text-xs text-tan">Turn {t.turn}</span>
								{/if}
								{#if t.playerId != null}
									{@const p = playerById.get(t.playerId)}
									{#if p}
										<span class="text-xs">
											{@render playerName(p.label, p.nation, p.color)}
										</span>
									{/if}
								{/if}
								{#if t.replaced}
									<span class="text-xs italic text-tan">Replaced</span>
								{/if}
							</li>
						{/each}
					</ul>
				{/if}

				<button
					type="button"
					class="mt-3 flex w-full items-center gap-2 rounded text-left text-sm transition-colors hover:bg-surface-hover disabled:cursor-default disabled:hover:bg-transparent"
					onclick={() => toggle(name)}
					disabled={card.cityCount === 0}
					aria-expanded={card.cityCount > 0 ? expanded.has(name) : undefined}
				>
					{#if card.cityCount > 0}
						<svg
							xmlns="http://www.w3.org/2000/svg"
							class="h-4 w-4 shrink-0 text-tan opacity-70 transition-transform"
							class:rotate-90={expanded.has(name)}
							viewBox="0 0 20 20"
							fill="currentColor"
							aria-hidden="true"
						>
							<path
								fill-rule="evenodd"
								d="M7.21 14.77a.75.75 0 010-1.06L10.94 10 7.21 6.29a.75.75 0 111.06-1.06l4.25 4.25a.75.75 0 010 1.06l-4.25 4.25a.75.75 0 01-1.06-.02z"
								clip-rule="evenodd"
							/>
						</svg>
					{:else}
						<span class="inline-block h-4 w-4 shrink-0" aria-hidden="true"
						></span>
					{/if}
					<span class="font-bold text-gray-400">
						{plural(card.cityCount, "city", "cities")}
					</span>
					<span class="flex flex-wrap gap-x-3">
						{#each card.cityGroups as g (`${g.playerId}|${g.tribe}|${g.nation}`)}
							{@const p =
								g.playerId != null ? playerById.get(g.playerId) : undefined}
							{@const owner = cityOwner(g.nation, g.tribe)}
							<span class="inline-flex items-center gap-1">
								{@render playerName(
									p?.label ?? owner.label,
									p?.nation ?? owner.crestKey,
									p?.color ?? owner.color,
								)}
								<span class="text-white">{g.cities.length}</span>
							</span>
						{/each}
					</span>
				</button>
				{#if expanded.has(name)}
					<ul class="ml-6 mt-1 space-y-1 text-sm">
						{#each card.cityGroups as g (`${g.playerId}|${g.tribe}|${g.nation}`)}
							{@const p =
								g.playerId != null ? playerById.get(g.playerId) : undefined}
							{@const owner = cityOwner(g.nation, g.tribe)}
							<li>
								{@render playerName(
									p?.label ?? owner.label,
									p?.nation ?? owner.crestKey,
									p?.color ?? owner.color,
								)}:
								<span class="text-white">
									{g.cities
										.map((c) =>
											c.city_id === card.religion.holy_city_xml_id
												? `${cityName(c.city_name)} (holy city)`
												: cityName(c.city_name),
										)
										.join(", ")}
								</span>
							</li>
						{/each}
					</ul>
				{/if}
			</section>
		{/each}
	</div>

	<div class="grid items-start gap-4 lg:grid-cols-2">
		{#each nations as { player, option } (player.playerId)}
			<section class="rounded-lg bg-surface p-4">
				<h2 class="mb-2 text-lg">
					{@render playerName(player.label, player.nation, player.color)}
				</h2>
				<p class="text-sm text-white">
					<span class="font-bold text-gray-400">State religion</span>
					{#if player.state_religion}
						{@render religionLabel(player.state_religion)}
					{:else}
						<span class="text-tan">None</span>
					{/if}
				</p>
				{#if player.state_religion_change_count != null}
					<p class="text-sm text-tan">
						Adopted a state religion {plural(
							player.state_religion_change_count,
							"time",
						)}
					</p>
				{/if}
				{#if option}
					<div class="mt-3">
						<ChartContainer
							{option}
							height="320px"
							title="{player.label} religion opinion"
						/>
					</div>
				{/if}
			</section>
		{/each}
	</div>
{/if}
