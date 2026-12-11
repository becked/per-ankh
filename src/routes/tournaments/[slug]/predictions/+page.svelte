<script lang="ts">
	// Championship predictions (docs/tournament-predictions-design.md): pick the
	// winner of each match before it locks, pick a champion, and a leaderboard
	// of who called it best. The read carries ids and counts only; every name
	// and avatar comes from the bracket the [slug] layout loads, through the
	// same snapshot-vs-live helpers the bracket cards use, so a substitution
	// names the same player here as it does on the bracket.
	import {
		cloudApi,
		type PredictionMatch,
		type TournamentMatch,
	} from "$lib/api-cloud";
	import { signInDialog } from "$lib/auth/sign-in";
	import ProfileLink from "$lib/ProfileLink.svelte";
	import { runAction } from "$lib/tournament/async-action";
	import {
		championshipLiveSlots,
		roundTitle,
	} from "$lib/tournament/championship-rounds";
	import {
		isMatchParticipant,
		matchSlotAvatarUrl,
		matchSlotDisplayName,
		matchSlotOutcome,
	} from "$lib/tournament/match-occupant";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";
	import { buildSlotMaps } from "$lib/tournament/slot-identity";
	import {
		COARSE_TAP_TARGET,
		FRAMED_TABLE_ROW,
		FRAMED_TABLE_TD,
		FRAMED_TABLE_TH,
		FRAMED_TABLE_WRAPPER,
		PILL_CLASS,
		SECONDARY_BTN,
	} from "$lib/ui/classes";
	import Panel from "$lib/ui/Panel.svelte";
	import Select from "$lib/ui/Select.svelte";
	import { plural } from "$lib/utils/formatting";
	import type { PageData } from "./$types";

	let { data }: { data: PageData } = $props();

	const tournament = $derived(data.tournament);
	const predictions = $derived(data.predictions);
	const user = $derived(data.user);
	const champion = $derived(predictions.champion);

	// Live occupant name and avatar per championship seat: the fall-through for
	// a pending match, and the only source for the champion pick, which names a
	// seat rather than a match.
	const live = $derived(championshipLiveSlots(data.bracket));
	// Who sits in each seat, for "you're playing in this one": the map the
	// overview and matches pages hand isMatchParticipant.
	const slotUserIds = $derived(
		buildSlotMaps(data.standings, data.bracket).userIds,
	);
	const bracketMatchById = $derived(
		new Map(
			data.bracket.rounds.flatMap((r) => r.matches.map((m) => [m.match_id, m])),
		),
	);

	// This bracket's scale, round 1 first ("1/2/4/8/16"). Empty before the
	// championship has a round.
	const roundPointsLine = $derived(
		predictions.round_points.length > 0
			? predictions.round_points.join("/")
			: null,
	);

	// Newest round first: the round being played is the one worth looking at.
	const rounds = $derived(
		[...new Set(predictions.matches.map((m) => m.round_number))]
			.sort((a, b) => b - a)
			.map((roundNumber) => ({
				roundNumber,
				title: roundTitle(roundNumber, predictions.total_rounds),
				matches: predictions.matches.filter(
					(m) => m.round_number === roundNumber,
				),
			})),
	);

	// One write at a time across the page: every pick button gates on it.
	let busy = $state(false);
	const setBusy = (b: boolean) => (busy = b);

	// A pick button is live while the match is open: for a signed-in viewer
	// when the server says they may pick, and for a signed-out one so the click
	// can open the sign-in dialog (the #428 pattern, as on CastControls).
	function pickable(pm: PredictionMatch): boolean {
		return user == null ? !pm.locked : pm.can_pick;
	}

	// The viewer's pick unless it was cancelled. A cancelled pick reads as no
	// pick: no seat shows it, and choosing that seat again re-makes it.
	function standingPick<P extends { outcome: string }>(
		pick: P | null,
	): P | null {
		return pick?.outcome === "void" ? null : pick;
	}

	function pick(pm: PredictionMatch, slotId: string) {
		if (user == null) {
			signInDialog({ reason: "Sign in to predict this match." });
			return;
		}
		// Clicking the player you already picked clears the pick. A cancelled
		// pick (the matchup changed) is re-made instead, so it counts again.
		const clearing = standingPick(pm.my_pick)?.slot_id === slotId;
		void runAction(
			() =>
				clearing
					? cloudApi.clearMatchPrediction(tournament.tournament_id, pm.match_id)
					: cloudApi.setMatchPrediction(
							tournament.tournament_id,
							pm.match_id,
							slotId,
						),
			{ setBusy },
		);
	}

	function pickChampion(slotId: string | null) {
		void runAction(
			() =>
				slotId == null
					? cloudApi.clearChampionPrediction(tournament.tournament_id)
					: cloudApi.setChampionPrediction(tournament.tournament_id, slotId),
			{ setBusy },
		);
	}

	const championOptions = $derived(
		champion.eligible_slot_ids
			.map((id) => ({ value: id, label: live.labels[id] ?? "—" }))
			.sort((a, b) => a.label.localeCompare(b.label)),
	);

	const championSplit = $derived(
		champion.split == null
			? []
			: Object.entries(champion.split).sort(([, a], [, b]) => b - a),
	);

	const CHAMPION_OUTCOME_LABEL = {
		pending: "Still in",
		correct: "✓ Champion",
		wrong: "✗ Knocked out",
	} as const;

	// The one line under a match that says why it can't be picked, or what
	// happened to the viewer's pick. Null when the buttons speak for themselves.
	function matchNote(pm: PredictionMatch, m: TournamentMatch): string | null {
		if (m.status === "forfeit") return "Forfeit: doesn't count";
		if (pm.my_pick?.outcome === "void") return "Cancelled: the matchup changed";
		if (m.status !== "pending") return null;
		if (pm.locked) return "Locked";
		if (isMatchParticipant(m, slotUserIds, user)) {
			return "You're playing in this one";
		}
		return null;
	}
</script>

<div class="flex flex-col gap-4">
	<p class="text-sm text-tan">
		Pick the winner of each match before it starts.
		{#if roundPointsLine}
			Correct picks score {roundPointsLine} points by round, and the champion pick
			is worth {predictions.champion_points}.
		{:else}
			The champion pick is worth {predictions.champion_points}.
		{/if}
		Picks stay hidden until a match is over, and players can't pick their own matches.
	</p>

	<Panel title="Champion">
		<div class="flex flex-col gap-2 text-sm text-tan">
			{#if champion.my_pick}
				{@const mine = champion.my_pick}
				{#if mine.outcome === "void"}
					<!-- The seat's live name is the substitute's, not the player who
					     was picked, so a cancelled pick names nobody. -->
					<p class="text-muted">
						Your pick was cancelled: a substitute took the seat.
					</p>
				{:else}
					<div class="flex flex-wrap items-center gap-2">
						<span class="text-muted">Your pick:</span>
						<span class="flex items-center gap-1 font-bold">
							<PlayerAvatar avatarUrl={live.avatars[mine.slot_id] ?? null} />
							{live.labels[mine.slot_id] ?? "—"}
						</span>
						<span
							class:text-success={mine.outcome === "correct"}
							class:text-danger={mine.outcome === "wrong"}
							class:text-muted={mine.outcome === "pending"}
						>
							{CHAMPION_OUTCOME_LABEL[mine.outcome]}
						</span>
					</div>
				{/if}
			{/if}
			{#if champion.open && user == null}
				<div>
					<button
						type="button"
						class={SECONDARY_BTN}
						onclick={() =>
							signInDialog({ reason: "Sign in to pick a champion." })}
					>
						Pick a champion
					</button>
				</div>
			{:else if champion.open}
				<div class="flex flex-wrap items-center gap-2">
					<!-- A cancelled pick reads as no pick, so choosing the same seat
					     again (the substitute) re-makes it, as the match buttons do. -->
					<Select
						value={standingPick(champion.my_pick)?.slot_id ?? ""}
						onChange={(v) => v != null && pickChampion(v)}
						options={championOptions}
						placeholder="Pick a champion"
						ariaLabel="Champion pick"
						disabled={busy}
					/>
					{#if champion.my_pick}
						<button
							type="button"
							class={SECONDARY_BTN}
							disabled={busy}
							onclick={() => pickChampion(null)}
						>
							Clear
						</button>
					{/if}
				</div>
			{:else if champion.my_pick == null && user != null}
				<p class="text-muted">Champion picks are closed.</p>
			{/if}
			<p class="text-xs text-muted">
				{plural(champion.pick_count, "champion pick")}
			</p>
			{#if championSplit.length > 0}
				<ul class="flex flex-col gap-1 text-xs">
					{#each championSplit as [slotId, count] (slotId)}
						<li class="flex items-center gap-1">
							<PlayerAvatar
								avatarUrl={live.avatars[slotId] ?? null}
								size={14}
							/>
							<span>{live.labels[slotId] ?? "—"}</span>
							<span class="text-muted">{count}</span>
						</li>
					{/each}
				</ul>
			{/if}
		</div>
	</Panel>

	<Panel title="Matches">
		{#if rounds.length === 0}
			<p class="text-sm text-muted">
				Matches appear here once the championship starts.
			</p>
		{:else}
			<div class="flex flex-col gap-4">
				{#each rounds as round (round.roundNumber)}
					<section>
						<h3 class="mb-2 text-sm font-bold text-tan">{round.title}</h3>
						<div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
							{#each round.matches as pm (pm.match_id)}
								{@const m = bracketMatchById.get(pm.match_id)}
								{#if m}
									{@render matchCard(pm, m)}
								{/if}
							{/each}
						</div>
					</section>
				{/each}
			</div>
		{/if}
	</Panel>

	<Panel title="Leaderboard">
		{#if predictions.leaderboard.length === 0}
			<p class="text-sm text-muted">No predictions yet.</p>
		{:else}
			<div class={FRAMED_TABLE_WRAPPER}>
				<table class="w-full text-xs">
					<thead>
						<tr>
							<th class={FRAMED_TABLE_TH}>#</th>
							<th class={FRAMED_TABLE_TH}>Player</th>
							<th class={FRAMED_TABLE_TH}>Points</th>
							<th class={FRAMED_TABLE_TH}>Correct</th>
						</tr>
					</thead>
					<tbody>
						{#each predictions.leaderboard as row (row.user_id)}
							{@const isViewer = row.user_id === user?.user_id}
							<tr class={FRAMED_TABLE_ROW}>
								<td
									class="{FRAMED_TABLE_TD} border-l-2 font-mono {isViewer
										? 'border-orange'
										: 'border-transparent'}">{row.rank}</td
								>
								<td class={FRAMED_TABLE_TD}>
									<span class="flex items-center gap-1">
										<ProfileLink
											userId={row.user_id}
											slug={row.slug}
											class="flex min-w-0 items-center gap-1 hover:underline {COARSE_TAP_TARGET}"
										>
											<PlayerAvatar avatarUrl={row.avatar_url} size={15} />
											<span class:text-orange={isViewer}>
												{row.display_name || "Unknown"}
											</span>
										</ProfileLink>
										{#if row.champion_correct}
											<span
												class="{PILL_CLASS} bg-success/15 text-success"
												title="Picked the champion">Champion</span
											>
										{/if}
									</span>
								</td>
								<td class="{FRAMED_TABLE_TD} font-bold">{row.points}</td>
								<td class={FRAMED_TABLE_TD}>{row.correct}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}
	</Panel>
</div>

{#snippet matchCard(pm: PredictionMatch, m: TournamentMatch)}
	{@const note = matchNote(pm, m)}
	<div class="flex flex-col gap-1.5 rounded-lg bg-surface-raised p-2 text-xs">
		{@render pickButton(pm, m, "a")}
		{@render pickButton(pm, m, "b")}
		<div class="flex flex-wrap items-center gap-x-2 text-muted">
			<span>{plural(pm.points, "pt")}</span>
			<span>{plural(pm.pick_count, "prediction")}</span>
			{#if note}
				<span class="ml-auto">{note}</span>
			{/if}
		</div>
	</div>
{/snippet}

{#snippet pickButton(pm: PredictionMatch, m: TournamentMatch, side: "a" | "b")}
	{@const slotId = side === "a" ? m.slot_a_id : m.slot_b_id}
	{@const mine = m.status === "forfeit" ? pm.my_pick : standingPick(pm.my_pick)}
	{@const picked = slotId != null && mine?.slot_id === slotId}
	{@const outcome = picked ? mine?.outcome : null}
	{@const won = matchSlotOutcome(m, side) === "won"}
	{#if slotId}
		<button
			type="button"
			class="flex w-full items-center gap-1.5 rounded border px-2 py-1 text-left text-tan transition-colors enabled:hover:border-orange disabled:cursor-default {picked
				? 'border-orange bg-surface-hover'
				: 'border-input'}"
			disabled={busy || !pickable(pm)}
			aria-pressed={picked}
			onclick={() => pick(pm, slotId)}
		>
			<PlayerAvatar avatarUrl={matchSlotAvatarUrl(m, side, live.avatars)} />
			<span class="min-w-0 flex-1 truncate" class:font-bold={won}>
				{matchSlotDisplayName(m, side, live.labels) ?? "—"}
			</span>
			{#if outcome === "correct"}
				<span class="text-success" title="Correct">✓</span>
			{:else if outcome === "wrong"}
				<span class="text-danger" title="Wrong">✗</span>
			{/if}
			{#if pm.split}
				<span class="font-mono text-muted">{pm.split[slotId] ?? 0}</span>
			{/if}
		</button>
	{/if}
{/snippet}
