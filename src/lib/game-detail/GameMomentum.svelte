<script lang="ts">
	// The momentum chart of a two-human game and its written turning-point
	// summary (#406, #407). The Overview tab leads with it, and so does a
	// game's phone recap (GameDetailView), which shows it without the rest of
	// the tab. Renders nothing for any other game.
	import { page } from "$app/state";
	import {
		cloudApi,
		type MomentumSummary,
		type MomentumSummaryStatus,
	} from "$lib/api-cloud";
	import { WAIT_UNTIL_LIMIT_MS } from "$lib/momentum-summary/limits";
	import type { CityInfo } from "$lib/types/CityInfo";
	import type { EventLog } from "$lib/types/EventLog";
	import type { PlayerHistory } from "$lib/types/PlayerHistory";
	import type { YieldHistory } from "$lib/types/YieldHistory";
	import type { TileOwnershipEntry } from "$lib/parser/types";
	import type { DetailPlayer } from "./helpers";
	import { momentumCurve, twoHumanSeats, type MomentumCurve } from "./momentum";
	import MomentumPanel from "./MomentumPanel.svelte";

	let {
		players,
		leadPlayerId,
		totalTurns,
		playerHistory,
		allYields,
		cities,
		tileOwnershipHistory,
		eventLogs,
		momentumSummary,
		momentumSummaryPending,
	}: {
		players: DetailPlayer[];
		// The seat to lead with — resolved by `leadPlayerId` (helpers.ts).
		leadPlayerId: number | null;
		totalTurns: number;
		playerHistory: PlayerHistory[];
		allYields: YieldHistory[];
		cities: CityInfo[];
		// Who held each tile when: the summary colours a city it names by its
		// holder at the stretch's turn.
		tileOwnershipHistory: TileOwnershipEntry[];
		eventLogs: EventLog[];
		// The written summary, when the Worker has stored one (cloud-only,
		// issue #406).
		momentumSummary: MomentumSummary | null;
		// True when this view may have started a summary attempt, which this
		// then polls for (below).
		momentumSummaryPending: boolean;
	} = $props();

	// ─── Momentum ─────────────────────────────────────────────────────
	// The fitted win-probability curve for duels: who was winning, turn by
	// turn, with the exact decomposition of why in the detail panel below the
	// chart. Retrospective by construction — weights are fitted on the corpus
	// and the progress interpolation keys on the final turn.
	const duelists = $derived.by(() => {
		const humans = twoHumanSeats(players);
		if (!humans) return null;
		// Lead seat first, so the plotted line is "my side" when there is one.
		const ordered = [...humans].sort(
			(a, b) =>
				(a.playerId === leadPlayerId ? 0 : 1) -
				(b.playerId === leadPlayerId ? 0 : 1),
		);
		return ordered as [DetailPlayer, DetailPlayer];
	});

	const momentum = $derived.by<MomentumCurve | null>(() => {
		const duo = duelists;
		if (!duo) return null;
		if (duo[0].player_id == null || duo[1].player_id == null) return null;
		return momentumCurve({
			a: duo[0].player_id,
			b: duo[1].player_id,
			finalTurn: totalTurns,
			yieldHistory: allYields,
			playerHistory,
		});
	});

	// The written summary, when a view may have started its attempt: GET
	// /v1/games/:id answers before the attempt finishes, so this asks the
	// Worker for the result and shows it without a reload. It polls until the
	// summary is stored, the attempt fails, or the waitUntil limit passes,
	// after which no attempt can still be running. The first poll waits past
	// the model call's median, so the usual case is one request. Two "none"
	// answers in a row mean the attempt refused and left no row: the off switch
	// and a curve too short to score refuse before the claim, and an AI ledger
	// refusal gives a first claim back.
	const SUMMARY_FIRST_POLL_MS = 3000;
	const SUMMARY_POLL_MS = 2000;
	const SUMMARY_MAX_NONE = 2;

	const gameId = $derived(page.params.id ?? "");
	// Keyed by game, because the page component is reused when the route moves
	// to another game.
	let polledSummary = $state<{
		gameId: string;
		summary: MomentumSummary;
	} | null>(null);
	const summary = $derived(
		momentumSummary ??
			(polledSummary?.gameId === gameId ? polledSummary.summary : null),
	);

	$effect(() => {
		// Every input read before any early return, so each one is tracked.
		const id = gameId;
		const pending = momentumSummaryPending;
		const stored = momentumSummary;
		const curve = momentum;
		const duo = duelists;
		const polled = polledSummary?.gameId === id;
		if (!id || !pending || stored || !curve || !duo || polled) return;

		const controller = new AbortController();
		const started = Date.now();
		let nones = 0;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const poll = async (): Promise<void> => {
			let res: MomentumSummaryStatus;
			try {
				res = await cloudApi.getMomentumSummaryStatus(id, {
					signal: controller.signal,
				});
			} catch {
				return;
			}
			if (controller.signal.aborted) return;
			if (res.summary) {
				polledSummary = { gameId: id, summary: res.summary };
				return;
			}
			nones = res.status === "none" ? nones + 1 : 0;
			const waiting =
				res.status === "pending" ||
				(res.status === "none" && nones < SUMMARY_MAX_NONE);
			if (!waiting) return;
			if (Date.now() - started + SUMMARY_POLL_MS > WAIT_UNTIL_LIMIT_MS) return;
			timer = setTimeout(poll, SUMMARY_POLL_MS);
		};
		timer = setTimeout(poll, SUMMARY_FIRST_POLL_MS);
		return () => {
			controller.abort();
			clearTimeout(timer);
		};
	});
</script>

{#if momentum && duelists}
	<div class="mb-4">
		<MomentumPanel
			curve={momentum}
			a={duelists[0]}
			b={duelists[1]}
			{players}
			{cities}
			{tileOwnershipHistory}
			{eventLogs}
			{summary}
		/>
	</div>
{/if}
