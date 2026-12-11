<script lang="ts">
	// The one match table, shared by every tournament match surface (the matches
	// page, the Cast view, the overview's Up Next and Next Match panels). The
	// caller builds + filters + sorts the rows and picks which columns to show;
	// this owns all the cell markup, so a match row and a part row render
	// identically. It reports header clicks (when sortable) and row clicks (when
	// clickable), and composes the trailing actions column: the schedule editor
	// (SchedulePopover) on a match still awaiting a time, the cast buttons
	// (CastControls) on a scheduled sitting the viewer isn't playing in.
	//
	// Columns are keyed off the shared registry (matches-table.ts).
	//
	// On a phone each row is a card instead of a table row (#454). The time
	// leads, with the match number on the right. The two players follow one
	// per line, as the bracket cards draw them, with the bracket and map under
	// them. The casters, streams and game link close the card, with the
	// actions on the right. A card draws only the sections its mount's columns
	// include, from the same cell snippets as the table, and leaves out a
	// section with nothing to show. A sortable mount keeps its sort as a row of
	// the column labels above the cards.
	import type {
		TournamentMatch,
		TournamentMatchPartStream,
		UserMe,
	} from "$lib/api-cloud";
	import SpriteIcon from "$lib/game-detail/SpriteIcon.svelte";
	import ProfileLink from "$lib/ProfileLink.svelte";
	import { isLinkClick } from "$lib/utils/row-click";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";
	import CastControls from "$lib/tournament/CastControls.svelte";
	import SchedulePopover from "$lib/tournament/SchedulePopover.svelte";
	import { matchBracketLabel } from "$lib/tournament/bracket-label";
	import {
		matchSlotArchetype,
		matchSlotAvatarUrl,
		matchSlotDisplayName,
		matchSlotNation,
		matchSlotOutcome,
		matchSlotSlug,
		matchSlotUserId,
	} from "$lib/tournament/match-occupant";
	import {
		atlasMapUrl,
		distinguishingOptions,
		mapInAtlas,
		mapPoolLabel,
		poolEntryById,
	} from "$lib/tournament/map-script-options";
	import { padMatchNumber } from "$lib/tournament/match-numbers";
	import {
		matchStatusGroup,
		matchSortInstant,
		rowCasters,
		rowStreams,
		rowCanSchedule,
		rowIsCastableByViewer,
		rowIsPendingSitting,
		type MatchColumn,
		type MatchRow,
		type MatchTableTournament,
	} from "$lib/tournament/matches-table";
	import {
		COARSE_TAP_TARGET,
		FRAMED_TABLE_ROW,
		FRAMED_TABLE_TD,
		FRAMED_TABLE_TH,
		FRAMED_TABLE_WRAPPER,
	} from "$lib/ui/classes";
	import { phoneLayout } from "$lib/ui/phone-layout.svelte";
	import type { ScheduleZone } from "$lib/tournament/schedule";
	import { clockFaceIs12Hour } from "$lib/stores/clock-face.svelte";
	import {
		archetypeSpriteKey,
		formatArchetype,
		formatRelativeToNow,
		formatScheduledInZone,
		nationName,
	} from "$lib/utils/formatting";
	import { resolve } from "$app/paths";

	let {
		columns,
		rows,
		zone,
		tournament,
		user,
		slotLabels,
		slotUserIds,
		slotSlugs,
		slotAvatars,
		isAdmin = false,
		sortColumn = null,
		sortDirection = "asc",
		onSort,
		onRowClick,
		isLive,
		stickyHeader = false,
		emptyMessage = "No matches",
	}: {
		columns: MatchColumn[];
		rows: MatchRow[];
		zone: ScheduleZone;
		// Only the four fields the cells (and the cast controls) actually read —
		// not a whole TournamentDetail, so a cross-tournament surface can group
		// rows and hand each group its own compact context.
		tournament: MatchTableTournament;
		// The signed-in viewer (null when anonymous), for the actions column: a row
		// awaiting a time offers Schedule to its own two players, and a scheduled
		// one offers the cast buttons to everyone else (resolved against
		// slotUserIds). A signed-out viewer gets the cast buttons too, and
		// CastControls opens the sign-in dialog on a click.
		user: UserMe | null;
		slotLabels: Record<string, string>;
		// Live slot → per-ankh account, the fallback half of the same snapshot-
		// first rule the labels and avatars resolve under. Read by the player cells
		// and by the actions column's participant gate (casters carry their own
		// user_id on the part).
		slotUserIds: Record<string, string | null>;
		// Live slot → that account's profile slug, the same fallback half
		// again. Only the player cells read it (casters carry their own slug).
		slotSlugs: Record<string, string | null>;
		slotAvatars: Record<string, string | null>;
		// Whether the viewer administers THIS tournament — the actions column's only
		// other input: an admin gets Schedule on every match still awaiting a time,
		// not just their own. A separate prop rather than a field on
		// MatchTableTournament, because that type is satisfied structurally by the
		// profile tab's cross-tournament context, which has no admin notion. Defaults
		// off, which is the honest answer for every surface that doesn't know.
		isAdmin?: boolean;
		// The active sort column/direction, for the header arrow. Only meaningful
		// alongside onSort (a sortable surface).
		sortColumn?: string | null;
		sortDirection?: "asc" | "desc";
		// When set, headers are clickable and call this with the column key.
		// eslint-disable-next-line no-unused-vars -- documentary param name
		onSort?: (key: string) => void;
		// When set, rows are clickable and call this (typically to open the match
		// card). The cast controls stopPropagation so they don't also fire it; a
		// click on a link in the row is skipped by isLinkClick, because the link
		// is already navigating.
		// eslint-disable-next-line no-unused-vars -- documentary param names
		onRowClick?: (match: TournamentMatch, e: MouseEvent) => void;
		// Opt-in per-row "live now" flag (the Live & Upcoming panel passes it). When
		// it returns true the time cell shows a LIVE badge. Undefined for surfaces
		// that don't distinguish live sittings, so they render unchanged.
		// eslint-disable-next-line no-unused-vars -- documentary param name
		isLive?: (row: MatchRow) => boolean;
		// Sticky header for the full-page table (it scrolls inside its own pane);
		// off for the compact panel/cast mounts.
		stickyHeader?: boolean;
		emptyMessage?: string;
	} = $props();

	// The viewer's clock face, read once for the whole table rather than per time
	// cell. Flipping it re-renders this component (see clock-face.svelte.ts); the
	// UTC clock ignores it and stays 24-hour.
	const use12Hour = $derived(clockFaceIs12Hour());

	const distinguishing = $derived(distinguishingOptions(tournament.map_pool));

	const asCards = $derived(phoneLayout.current);

	// Whether this mount shows the "Match N" handle as its own column — a
	// property of the table, not of any row, so the Match cell reads it rather
	// than re-scanning the column list per cell. A card never renders the
	// Match cell. It carries the number in its top line.
	const showsNumberColumn = $derived(columns.some((c) => c.key === "number"));
	// The card's optional sections, read once per table by the same rule. The
	// players and the match number show on every card.
	const cardShows = $derived({
		time: columns.some((c) => c.key === "time"),
		broadcast: columns.some((c) => c.key === "broadcast"),
		game: columns.some((c) => c.key === "game"),
		actions: columns.some((c) => c.key === "actions"),
	});

	// Part rows key by match+part (part ids are only unique within a match — the
	// 0029 backfill mints "p1" per migrated match); match rows key by match id.
	function rowKey(row: MatchRow): string {
		return row.part
			? `${row.match.match_id}:${row.part.id}`
			: row.match.match_id;
	}

	// Whether a row's broadcast cell has more than "—" to show: a caster, a
	// stream, or the "needs a caster" flag.
	function rowHasBroadcast(row: MatchRow): boolean {
		return (
			rowCasters(row).length > 0 ||
			rowStreams(row).length > 0 ||
			rowIsPendingSitting(row)
		);
	}

	// The control a row's actions column holds. The two are disjoint by
	// construction: a match awaiting a time gets Schedule (its two players, or
	// an admin), and a scheduled sitting gets the cast buttons (anyone not
	// playing in it).
	function rowAction(row: MatchRow): "schedule" | "cast" | null {
		if (rowCanSchedule(row, slotUserIds, user, isAdmin)) return "schedule";
		if (rowIsCastableByViewer(row, slotUserIds, user)) return "cast";
		return null;
	}

	// The shared framed-box treatment ($lib/ui/classes) plus this component's
	// two modifiers: a sticky header for the full-page mount, and the clickable
	// affordance on a sortable column.
	function thClass(sortable: boolean): string {
		const sticky = stickyHeader ? "sticky -top-4 z-10 " : "";
		const s = sortable
			? "cursor-pointer transition-colors hover:text-orange "
			: "";
		return `${sticky}${s}${FRAMED_TABLE_TH}`;
	}
</script>

<!-- One player's cell: crest + avatar + name. A side with no occupant reads
     "Bye" (a real match's empty side B) or "TBD" (a bracket placeholder whose
     feeder hasn't decided — the synthesizer leaves side A as "" and side B as
     null, and a bye is never a placeholder, so the two can't collide).
     A decided match emphasizes its winner (bold orange, as the Swiss and
     championship bracket cards already do) and dims the loser — the outcome
     lives here rather than in a `result` column, which would be
     perspective-dependent ("W" for whom?) where every other column is not.
     Avatar + name link to the occupant's profile when they have an account;
     the crest is the nation, not the player, so it stays outside the link. -->
{#snippet playerCell(m: TournamentMatch, side: "a" | "b")}
	{@const slotId = side === "a" ? m.slot_a_id : m.slot_b_id}
	{#if slotId === null || slotId === ""}
		<span class="opacity-60"
			>{side === "b" && m.is_placeholder !== true ? "Bye" : "TBD"}</span
		>
	{:else}
		{@const nation = matchSlotNation(m, side)}
		{@const archetype = matchSlotArchetype(m, side)}
		{@const name = matchSlotDisplayName(m, side, slotLabels) ?? "—"}
		{@const outcome = matchSlotOutcome(m, side)}
		<span
			class="inline-flex min-w-0 items-center gap-1"
			class:opacity-60={outcome === "lost"}
		>
			{#if nation}
				<SpriteIcon
					category="crests"
					value={nation}
					size={16}
					alt={nationName(nation)}
				/>
			{/if}
			<!-- Starting-ruler archetype glyph beside the crest — the game facts
			     of the side (what nation, what leader roll), from the same
			     player_summaries row, ahead of who played it. -->
			{#if archetype}
				<SpriteIcon
					category="traits-trimmed"
					value={archetypeSpriteKey(archetype)}
					size={16}
					alt={formatArchetype(archetype)}
				/>
			{/if}
			<ProfileLink
				userId={matchSlotUserId(m, side, slotUserIds)}
				slug={matchSlotSlug(m, side, slotSlugs)}
				class="inline-flex min-w-0 items-center gap-1 hover:underline {COARSE_TAP_TARGET}"
			>
				<PlayerAvatar
					avatarUrl={matchSlotAvatarUrl(m, side, slotAvatars)}
					size={16}
				/>
				<span
					class="truncate {outcome === 'won'
						? 'font-bold text-orange'
						: 'text-bright'}">{name}</span
				>
			</ProfileLink>
		</span>
	{/if}
{/snippet}

<!-- One stream/recording link: external-link icon + the stream's label (or a
     generic "Stream" when untagged). Repeated per stream so a match's multiple
     POVs/VODs each keep their own label. -->
{#snippet streamLink(s: TournamentMatchPartStream)}
	<!-- External stream URL (youtube/twitch), validated host-side; not an app
	     route, so resolve() doesn't apply. -->
	<!-- eslint-disable svelte/no-navigation-without-resolve -->
	<a
		href={s.url}
		target="_blank"
		rel="noopener noreferrer"
		class="inline-flex items-center gap-1 text-tan hover:underline {COARSE_TAP_TARGET}"
	>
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
		{s.label?.trim() || "Stream"}
	</a>
	<!-- eslint-enable svelte/no-navigation-without-resolve -->
{/snippet}

<!-- Bracket + map as subtext under the players, so a row reads the same on
     every surface (the Cast tab's old two-line layout, now shared by all
     match tables and the phone cards). -->
{#snippet matchSubtext(m: TournamentMatch)}
	{@const bracketLabel = matchBracketLabel(tournament, m)}
	{@const entry = poolEntryById(tournament.map_pool, m.map_pool_id)}
	{#if bracketLabel || entry}
		<span class="text-xs opacity-75">
			{bracketLabel}
			{#if entry}
				{#if bracketLabel}·{/if}
				{#if mapInAtlas(entry)}
					<!-- External atlas image, not an app route. -->
					<!-- eslint-disable svelte/no-navigation-without-resolve -->
					<a
						href={atlasMapUrl(entry)}
						target="_blank"
						rel="noopener noreferrer"
						class="hover:text-orange hover:underline {COARSE_TAP_TARGET}"
					>
						{mapPoolLabel(entry, distinguishing, true)}
					</a>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
				{:else}
					{mapPoolLabel(entry, distinguishing, true)}
				{/if}
			{/if}
		</span>
	{/if}
{/snippet}

<!-- One column's cell for one row, shared by the table and the phone cards. -->
{#snippet cell(row: MatchRow, key: string)}
	{@const m = row.match}
	{#if key === "number"}
		{#if m.match_number != null}
			<span class="opacity-75">{padMatchNumber(m.match_number)}</span>
		{/if}
	{:else if key === "matchup"}
		<div class="flex flex-col gap-0.5">
			<span class="inline-flex items-center gap-2">
				<!-- Inline handle only when the surface doesn't already
				     show it as its own # column. -->
				{#if m.match_number != null && !showsNumberColumn}
					<span class="shrink-0 opacity-75">
						{padMatchNumber(m.match_number)}
					</span>
				{/if}
				{@render playerCell(m, "a")}
				<span class="shrink-0 opacity-60">v</span>
				{@render playerCell(m, "b")}
			</span>
			{@render matchSubtext(m)}
		</div>
	{:else if key === "time"}
		{#if row.part}
			{@const live = isLive?.(row) ?? false}
			<div class="flex items-center gap-2">
				<span
					>{formatScheduledInZone(row.part.scheduled_at, zone, use12Hour)}</span
				>
				{#if live}
					<span
						class="inline-flex items-center gap-1 rounded bg-orange/15 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-orange"
					>
						<span class="h-1.5 w-1.5 rounded-full bg-orange"></span>
						Live
					</span>
				{/if}
			</div>
			<div class="text-xs opacity-75">
				{formatRelativeToNow(row.part.scheduled_at, zone)}{#if row.split}
					· Pt {row.partNumber}{/if}
			</div>
		{:else}
			{@const g = matchStatusGroup(m)}
			{@const instant = matchSortInstant(m)}
			{@const t = formatScheduledInZone(instant, zone, use12Hour)}
			{#if instant}
				{@const rel = formatRelativeToNow(instant, zone)}
				<!-- A real instant (scheduled or overdue): show it with the same
				     relative subtext the part rows carry. An overdue (in-progress)
				     match keeps its last-started time visible; the relative subtext
				     ("2h ago") is what conveys how overdue it is. -->
				<div>{t}</div>
				{#if rel}<div class="text-xs opacity-75">{rel}</div>{/if}
			{:else if g === "completed"}
				<!-- Completed matches get a badge mirroring the Live one (same
				     pill shape + alpha fill, success color instead of orange). -->
				<span
					class="inline-flex items-center gap-1 rounded bg-success/15 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-success"
				>
					<span class="h-1.5 w-1.5 rounded-full bg-success"></span>
					Completed
				</span>
			{:else if m.is_placeholder}
				<!-- A bracket cell the backend hasn't generated yet: there's
				     nothing to schedule until the feeding round reports, so it
				     reads as waiting rather than as an unscheduled match
				     somebody forgot. Same wording as the match card's chip. -->
				<span class="opacity-70">Awaiting prior round</span>
			{:else}
				Not scheduled
			{/if}
		{/if}
	{:else if key === "broadcast"}
		{@const casters = rowCasters(row)}
		{@const streams = rowStreams(row)}
		{@const pendingSitting = rowIsPendingSitting(row)}
		<!-- Main line: the first stream + "by {streamer} with
		     {co-casters}". Further streams (a match's extra POVs/VODs —
		     often labeled "part 2", "part 3") stack as subtext beneath. Each
		     piece is optional — a caster-only row is just the name(s) (no
		     "by"); a casterless pending sitting shows the "needs a caster"
		     flag; the cast buttons live in the trailing actions column. -->
		<div class="flex flex-col items-start gap-0.5">
			{#if streams.length > 0 || casters.length > 0}
				<div class="flex items-center gap-x-1.5">
					<!-- First stream, a little smaller than the caster name. -->
					{#if streams.length > 0}
						<span class="text-xs">
							{@render streamLink(streams[0])}
						</span>
					{/if}
					<!-- Streamer (index 0), then any co-casters introduced by a
					     muted "with"; the whole group prefixed with a small "by"
					     when a stream precedes. -->
					{#if casters.length > 0}
						{#if streams.length > 0}
							<span class="text-[10px] opacity-60">by</span>
						{/if}
						<span class="inline-flex items-center gap-1.5">
							<span class="inline-flex items-center gap-1">
								<!-- Free-text casters (an admin typed a name) carry a
								     null user_id and stay unlinked. -->
								<ProfileLink
									userId={casters[0].user_id}
									slug={casters[0].slug}
									class="inline-flex items-center gap-1 hover:underline {COARSE_TAP_TARGET}"
								>
									<PlayerAvatar avatarUrl={casters[0].avatar_url} size={16} />
									{casters[0].display_name ?? casters[0].name}
								</ProfileLink>
							</span>
							{#if casters.length > 1}
								<span class="text-[10px] opacity-60">with</span>
								{#each casters.slice(1) as c, i (i)}
									{#if i > 0}<span class="opacity-40">,</span>{/if}
									<span class="inline-flex items-center gap-1 opacity-70">
										<ProfileLink
											userId={c.user_id}
											slug={c.slug}
											class="inline-flex items-center gap-1 hover:underline {COARSE_TAP_TARGET}"
										>
											<PlayerAvatar avatarUrl={c.avatar_url} size={16} />
											{c.display_name ?? c.name}
										</ProfileLink>
									</span>
								{/each}
							{/if}
						</span>
					{/if}
				</div>
			{/if}
			<!-- Streams 2..N as muted subtext lines, one per line. -->
			{#each streams.slice(1) as s, i (i)}
				<span class="text-xs opacity-70">{@render streamLink(s)}</span>
			{/each}
			<!-- Casterless pending sitting: the recruiting flag (the buttons
			     that act on it are in the actions column). -->
			{#if pendingSitting && casters.length === 0}
				<span
					class="rounded bg-orange/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-orange"
					>needs a caster</span
				>
			{/if}
			<!-- Nothing to show: no caster, no stream, and not a castable
			     sitting (e.g. a completed match with no VOD). -->
			{#if !rowHasBroadcast(row)}
				<span>—</span>
			{/if}
		</div>
	{:else if key === "game"}
		<!-- The uploaded save's game page — the row's clickable access
		     to the game itself. "—" when no save is linked (pending, or
		     a forfeit/bye reported without one). -->
		{#if m.game_id != null}
			<a
				href={resolve("/games/[id]", { id: m.game_id })}
				class="inline-flex items-center gap-1 text-tan hover:text-orange hover:underline {COARSE_TAP_TARGET}"
			>
				<SpriteIcon category="icons" value="REPLAY" size={18} alt="" />
				View game
			</a>
		{:else}
			<span class="opacity-60">—</span>
		{/if}
	{:else if key === "actions"}
		<!-- Trailing header-less column, right-aligned so the buttons line
		     up across rows. rowAction picks Schedule or the cast buttons. -->
		{@const action = rowAction(row)}
		{#if action === "schedule"}
			<!-- Right-aligned to match CastControls' own justify-end, and
			     stopPropagation for the same reason it has it: acting on a row
			     shouldn't also open the match card behind it. -->
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div
				class="flex justify-end"
				onclick={(e) => e.stopPropagation()}
				onkeydown={(e) => e.stopPropagation()}
			>
				<SchedulePopover match={m} {tournament} />
			</div>
		{:else if action === "cast"}
			<CastControls {row} {tournament} {user} />
		{/if}
	{/if}
{/snippet}

{#if asCards}
	{@const sortable = onSort
		? columns.filter((c) => c.label !== "")
		: ([] as MatchColumn[])}
	{#if sortable.length > 0}
		<div
			class="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] font-bold uppercase tracking-wide text-gray-100"
		>
			<span class="opacity-60">Sort</span>
			{#each sortable as column (column.key)}
				<button
					type="button"
					class="inline-flex items-center gap-1 uppercase transition-colors hover:text-orange {COARSE_TAP_TARGET}"
					onclick={() => onSort?.(column.key)}
				>
					{column.label}
					{#if sortColumn === column.key}
						<span class="text-orange">
							{sortDirection === "asc" ? "↑" : "↓"}
						</span>
					{/if}
				</button>
			{/each}
		</div>
	{/if}
	<div
		class="flex flex-col overflow-hidden rounded-lg border border-black text-sm"
	>
		{#each rows as row (rowKey(row))}
			{@const m = row.match}
			{@const broadcast = cardShows.broadcast && rowHasBroadcast(row)}
			{@const game = cardShows.game && m.game_id != null}
			{@const action = cardShows.actions ? rowAction(row) : null}
			<!-- The table rows' click, with no keyboard path of their own: the
			     row's links and buttons are its keyboard access. -->
			<div
				role="presentation"
				class="flex flex-col gap-2 px-3 py-2.5 text-tan {onRowClick
					? 'cursor-pointer '
					: ''}{FRAMED_TABLE_ROW}"
				onclick={onRowClick
					? (e) => {
							if (!isLinkClick(e)) onRowClick(m, e);
						}
					: undefined}
			>
				{#if cardShows.time || m.match_number != null}
					<div class="flex items-baseline gap-2">
						{#if cardShows.time}
							<!-- The time cell's two lines, side by side. -->
							<div
								class="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5"
							>
								{@render cell(row, "time")}
							</div>
						{/if}
						{#if m.match_number != null}
							<span class="ml-auto shrink-0 text-xs opacity-75">
								{padMatchNumber(m.match_number)}
							</span>
						{/if}
					</div>
				{/if}
				<div class="flex flex-col gap-0.5">
					<div class="flex min-w-0">{@render playerCell(m, "a")}</div>
					<div class="flex min-w-0">{@render playerCell(m, "b")}</div>
					{@render matchSubtext(m)}
				</div>
				{#if broadcast || game || action}
					<div class="flex items-center gap-2">
						{#if broadcast || game}
							<div class="flex min-w-0 flex-col items-start gap-1">
								{#if broadcast}{@render cell(row, "broadcast")}{/if}
								{#if game}{@render cell(row, "game")}{/if}
							</div>
						{/if}
						{#if action}
							<div class="ml-auto shrink-0">
								{@render cell(row, "actions")}
							</div>
						{/if}
					</div>
				{/if}
			</div>
		{:else}
			<div class="p-8 text-center italic text-tan">{emptyMessage}</div>
		{/each}
	</div>
{:else}
	<div class={FRAMED_TABLE_WRAPPER}>
		<table class="w-full border-collapse text-sm">
			<thead>
				<tr>
					{#each columns as column (column.key)}
						{@const sortable = !!onSort && column.label !== ""}
						<th
							class={thClass(sortable)}
							onclick={sortable ? () => onSort?.(column.key) : undefined}
						>
							<span class="inline-flex items-center gap-1">
								{column.label}
								{#if sortable && sortColumn === column.key}
									<span class="text-orange">
										{sortDirection === "asc" ? "↑" : "↓"}
									</span>
								{/if}
							</span>
						</th>
					{/each}
				</tr>
			</thead>
			<tbody>
				{#each rows as row (rowKey(row))}
					{@const m = row.match}
					<tr
						class="{onRowClick ? 'cursor-pointer ' : ''}{FRAMED_TABLE_ROW}"
						onclick={onRowClick
							? (e) => {
									if (!isLinkClick(e)) onRowClick(m, e);
								}
							: undefined}
					>
						{#each columns as column (column.key)}
							<td class={FRAMED_TABLE_TD}>
								{@render cell(row, column.key)}
							</td>
						{/each}
					</tr>
				{:else}
					<tr>
						<td
							colspan={columns.length}
							class="p-8 text-center italic text-tan"
						>
							{emptyMessage}
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
{/if}
