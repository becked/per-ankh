<script lang="ts">
	// The featured tournament's standings, in its home panel. Before there is a
	// bracket: the top of each division's Swiss standings. During the
	// championship: the players still in, by the round they are in. After it: the
	// champion and the runner-up. The whole panel is one link to the tournament,
	// so the names are plain text.
	import type {
		BracketResponse,
		BracketSlot,
		StandingsResponse,
	} from "$lib/api-cloud";
	import {
		championshipStandings,
		stillInByRound,
		type ChampionshipStanding,
	} from "$lib/tournament/championship-progress";
	import {
		championshipRounds,
		roundTitle,
	} from "$lib/tournament/championship-rounds";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";
	import { swissSlotLookups } from "$lib/tournament/swiss-flow";
	import PanelInset from "$lib/ui/PanelInset.svelte";
	import { formatRecord, plural } from "$lib/utils/formatting";

	let {
		standings,
		bracket,
		isComplete,
	}: {
		standings: StandingsResponse;
		bracket: BracketResponse;
		isComplete: boolean;
	} = $props();

	// Rows in a column: as many as fit the height TournamentUpcomingInset
	// reserves for its matches (`grid-rows-5` below is this number).
	const COLUMN_ROWS = 5;

	interface Row {
		key: string;
		avatarUrl: string | null;
		name: string;
		// Swiss rows only. Players in the same championship round are level.
		rank?: number;
		// At the row's right end: the Swiss record, or the championship seed that
		// orders the group.
		value: string | null;
		out: boolean;
		withdrawn: boolean;
	}

	interface Group {
		label: string;
		rows: Row[];
	}

	function championshipRow({ slot }: ChampionshipStanding<BracketSlot>): Row {
		return {
			key: slot.slot_id,
			avatarUrl: slot.avatar_url,
			name: slot.display_name ?? `seed ${slot.championship_seed ?? "?"}`,
			value:
				slot.championship_seed != null
					? `Seed ${slot.championship_seed}`
					: null,
			out: false,
			withdrawn: false,
		};
	}

	function championshipGroups(): Group[] {
		const rows = championshipStandings(
			bracket.slots,
			bracket.rounds,
			isComplete,
		);
		const champion = rows.find((r) => r.isChampion);
		if (champion) {
			// The one player who went out in the round the champion won.
			const runnerUp = rows.find(
				(r) => r.eliminated && r.round === champion.round,
			);
			return [
				{ label: "Champion", rows: [championshipRow(champion)] },
				...(runnerUp
					? [{ label: "Runner-up", rows: [championshipRow(runnerUp)] }]
					: []),
			];
		}
		const totalRounds = championshipRounds(bracket).length;
		return stillInByRound(rows)
			.slice(0, 2)
			.map(({ round, standings: group }) => ({
				// Winning the final puts a player one past the last round until the
				// tournament is marked complete.
				label: `${roundTitle(Math.min(round, totalRounds), totalRounds)} · ${plural(group.length, "player")}`,
				rows: group.map(championshipRow),
			}));
	}

	function swissGroups(): Group[] {
		return (["A", "B"] as const)
			.map((key): Group => {
				const division = standings.divisions[key];
				const { labels } = swissSlotLookups(division.standings);
				return {
					label: division.name,
					rows: division.standings.map((s) => ({
						key: s.slot_id,
						avatarUrl: s.avatar_url,
						name: labels[s.slot_id],
						rank: s.rank,
						value: formatRecord(s.wins, s.losses),
						out: s.status === "eliminated" || s.withdrawn,
						withdrawn: s.withdrawn,
					})),
				};
			})
			.filter((g) => g.rows.length > 0);
	}

	const groups = $derived(
		bracket.rounds.length > 0 ? championshipGroups() : swissGroups(),
	);
	// A group on its own has the width for two columns of names.
	const maxRows = $derived(groups.length > 1 ? COLUMN_ROWS : COLUMN_ROWS * 2);
</script>

<!-- Two groups share the panel's spare width equally: left, between and right. -->
<div
	class="grid gap-3 {groups.length > 1
		? 'grid-cols-[repeat(2,minmax(0,13.5rem))] justify-evenly'
		: 'mx-auto w-full max-w-md grid-cols-1'}"
>
	{#each groups as group, i (i)}
		<PanelInset overArt label={group.label} class="min-w-0">
			<ol
				class="grid auto-cols-fr grid-flow-col gap-x-4 gap-y-1 {group.rows
					.length > 1
					? 'grid-rows-5'
					: ''}"
			>
				{#each group.rows.slice(0, maxRows) as row (row.key)}
					<li
						class="flex min-w-0 items-center gap-1.5 text-xs"
						class:opacity-60={row.out}
					>
						{#if row.rank != null}
							<span class="w-4 shrink-0 text-right font-bold text-gray-400"
								>{row.rank}</span
							>
						{/if}
						<PlayerAvatar avatarUrl={row.avatarUrl} size={12} />
						<span
							class="min-w-0 flex-1 truncate font-semibold text-gray-200"
							class:line-through={row.withdrawn}>{row.name}</span
						>
						{#if row.value}
							<span class="shrink-0 tabular-nums text-tan">{row.value}</span>
						{/if}
					</li>
				{/each}
			</ol>
		</PanelInset>
	{/each}
</div>
