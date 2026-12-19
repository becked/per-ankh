<script lang="ts">
	// The featured tournament's latest championship results, as an inset of the
	// home hero panel. It takes the standings inset's place once the Swiss is
	// over: the Swiss ranking stops changing at the transition, and in a
	// knockout the latest results are what say who is still winning.
	//
	// Newest first by reported_at. Only a result that came in with a save has
	// one; a result an admin enters by hand and a withdrawal's forfeits leave it
	// null (issue #526). Those sort after every timed result, latest round
	// first, so they show only while fewer than MAX_ROWS results have a time.
	// Keeping them rather than dropping them is what keeps the empty state true.
	//
	// The rows take the Upcoming inset's shape, two lines each, so the pair
	// reads as the last games and the next ones, and two rows fill the same
	// fixed box exactly. Byes are left out: nobody played them.
	import type { BracketResponse, TournamentMatch } from "$lib/api-cloud";
	import {
		championshipRounds,
		roundTitle,
	} from "$lib/tournament/championship-rounds";
	import {
		matchSlotAvatarUrl,
		matchSlotDisplayName,
		matchSlotOutcome,
	} from "$lib/tournament/match-occupant";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";
	import type { SlotMaps } from "$lib/tournament/slot-identity";

	let { bracket, slots }: { bracket: BracketResponse; slots: SlotMaps } =
		$props();

	const MAX_ROWS = 2;

	interface ResultRow {
		match: TournamentMatch;
		roundNumber: number;
	}

	// Timed results first, newest first. reported_at is SQLite's
	// datetime('now') text from every writer, so string order is time order.
	// Ties, and the untimed results, go by bracket position: the latest round,
	// then the highest match number in it.
	function newestFirst(x: ResultRow, y: ResultRow): number {
		const a = x.match.reported_at;
		const b = y.match.reported_at;
		if (a !== b) {
			if (a === null) return 1;
			if (b === null) return -1;
			return a < b ? 1 : -1;
		}
		return (
			y.roundNumber - x.roundNumber ||
			(y.match.match_number ?? 0) - (x.match.match_number ?? 0)
		);
	}

	const rows = $derived(
		bracket.rounds
			.flatMap((r) =>
				r.matches
					.filter((m) => m.status === "complete" || m.status === "forfeit")
					.map((match) => ({ match, roundNumber: r.round_number })),
			)
			.sort(newestFirst)
			.slice(0, MAX_ROWS),
	);

	// The bracket's full depth, counted the way the bracket views count it, so
	// a round carries the same title here as on the tournament page.
	const totalRounds = $derived(championshipRounds(bracket).length);

	function side(m: TournamentMatch, s: "a" | "b"): string {
		return matchSlotDisplayName(m, s, slots.labels) ?? "Unclaimed";
	}

	function nameClass(m: TournamentMatch, s: "a" | "b"): string {
		return matchSlotOutcome(m, s) === "won"
			? "font-bold text-orange"
			: "text-tan";
	}
</script>

{#if rows.length > 0}
	<!-- The Upcoming inset's 22px indent, for the reason it gives: these rows
	     have no rank either, and the indent keeps this list's avatars in line
	     with Upcoming's when the two insets stack on a phone. -->
	<ul class="flex flex-col gap-1 pl-[22px]">
		{#each rows as { match, roundNumber } (match.match_id)}
			<li class="text-[11px]">
				<div class="flex items-center gap-1">
					<PlayerAvatar
						avatarUrl={matchSlotAvatarUrl(match, "a", slots.avatars)}
						size={14}
					/>
					<span class="min-w-0 truncate {nameClass(match, 'a')}"
						>{side(match, "a")}</span
					>
					<span class="shrink-0 text-gray-400">v</span>
					<PlayerAvatar
						avatarUrl={matchSlotAvatarUrl(match, "b", slots.avatars)}
						size={14}
					/>
					<span class="min-w-0 truncate {nameClass(match, 'b')}"
						>{side(match, "b")}</span
					>
				</div>
				<p class="text-[10px] text-gray-400">
					{roundTitle(roundNumber, totalRounds)}{#if match.status === "forfeit"}
						&middot; Forfeit{/if}
				</p>
			</li>
		{/each}
	</ul>
{:else}
	<p class="text-[11px] text-tan opacity-70">No results yet.</p>
{/if}
