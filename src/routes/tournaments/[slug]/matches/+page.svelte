<script lang="ts">
	// Tournament matches page. Two views, switched by the segmented control the
	// bracket/standings cards use: a sortable, filterable matches table (styled
	// like the game-detail Cities tab) and a monthly Calendar. A UTC/Local toggle
	// picks the active clock (times render in one zone; the calendar buckets days
	// by it). Clicking any match opens the match card anchored at the click point.
	import { fade } from "svelte/transition";
	import { goto, invalidateAll } from "$app/navigation";
	import { page } from "$app/state";
	import {
		ApiError,
		cloudApi,
		type TournamentMatch,
		type TournamentMatchPart,
		type UserMe,
	} from "$lib/api-cloud";
	import CollapsibleSearch from "$lib/CollapsibleSearch.svelte";
	import MatchDetailPopover, {
		pointerAnchor,
	} from "$lib/tournament/MatchDetailPopover.svelte";
	import MatchTable from "$lib/tournament/MatchTable.svelte";
	import {
		matchSlotDisplayName,
		matchupLabel,
	} from "$lib/tournament/match-occupant";
	import {
		toMatchRows,
		pickColumns,
		sortMatchRows,
		matchRowMatchesSearch,
		toggleMatchSort,
		DEFAULT_MATCHES_TABLE_STATE,
		type MatchRow,
		type MatchSortContext,
		type MatchTableState,
	} from "$lib/tournament/matches-table";
	import {
		partitionSchedule,
		scheduledDayKey,
		liveAndUpcoming,
	} from "$lib/tournament/schedule";
	import { getZoneClock } from "$lib/tournament/zone-context.svelte";
	import {
		matchParts,
		matchDisplayStatus,
		owedPartNumber,
		partInstant,
		upcomingScheduledParts,
		CAST_GRACE_MS,
		type NumberedPart,
	} from "$lib/tournament/parts";
	import { nowMs } from "$lib/stores/now.svelte";
	import { seshMatchLine, seshVersus } from "$lib/tournament/sesh";
	import CastView from "$lib/tournament/CastView.svelte";
	import CopyButton from "$lib/tournament/CopyButton.svelte";
	import SegmentedSwitch from "$lib/ui/SegmentedSwitch.svelte";
	import { buildSlotMaps } from "$lib/tournament/slot-identity";
	import { toast } from "$lib/ui/toast";
	import type { Measurable } from "$lib/ui/types";
	import { clockFaceIs12Hour } from "$lib/stores/clock-face.svelte";
	import { formatScheduledTimeInZone } from "$lib/utils/formatting";
	import type { PageData } from "./$types";

	let { data }: { data: PageData } = $props();

	const user = $derived(page.data.user as UserMe | null);
	const isAdmin = $derived(data.tournament.is_viewer_admin === true);

	const slotMaps = $derived(buildSlotMaps(data.standings, data.bracket));
	const partition = $derived(partitionSchedule(data.matches));

	// The viewer's clock face, for the calendar's time chips — MatchTable reads
	// it itself. Ignored while the zone toggle sits on UTC, always 24-hour.
	const use12Hour = $derived(clockFaceIs12Hour());

	// Admin "sesh.fyi"-style copy of upcoming (scheduled, still-pending) matches,
	// soonest first, with Discord timestamps — paste into a Discord scheduling /
	// announcement post. `<t:UNIX:F>` renders the full local date; `<t:UNIX:R>`
	// the relative "in X hours/days". A split match contributes one line per
	// scheduled part, tagged "(Part N)"; single-session matches read as just
	// "Match NNN". Each "all"-scope line also carries its caster status —
	// "[cast by X]" (with any stream links) or "[needs a caster]" — so the post
	// doubles as a watch-and-recruit announcement.
	function seshText(scope: "all" | "needs-casters" = "all"): string {
		const vs = (m: TournamentMatch) => seshVersus(m, slotMaps.labels);

		// Caster status suffix for a scheduled part in the "all" post: the
		// streamer (first caster) and any co-casters, plus their stream links, or
		// "[needs a caster]" when nobody's signed up. Stream URLs are wrapped in
		// <> so Discord suppresses the giant link-preview embeds — a column of
		// them would be unreadable.
		const casterTag = (part: TournamentMatchPart) => {
			if (part.casters.length === 0) return " [needs a caster]";
			const names = part.casters.map((c) => c.display_name ?? c.name ?? "?");
			const [streamer, ...co] = names;
			const by = co.length ? `${streamer} with ${co.join(", ")}` : streamer;
			const links = part.streams.map((s) => `<${s.url}>`).join(" ");
			return ` [cast by ${by}]${links ? ` ${links}` : ""}`;
		};

		// The "all" (sesh) scope lists only parts still ahead — a forward-looking
		// schedule post shouldn't name a sitting whose time has passed, so no
		// grace. The needs-casters scope (the Cast tab's copy) instead mirrors the
		// tab exactly: same "no caster signed up" rule AND the same CAST_GRACE_MS
		// window, so a just-started casterless sitting the tab still flags as
		// needing a caster also shows up in the copied recruit list.
		const scheduled = upcomingScheduledParts(
			data.matches,
			scope === "needs-casters" ? CAST_GRACE_MS : 0,
		)
			.filter(({ part }) => scope === "all" || part.casters.length === 0)
			.map(({ match, part, partNumber, split }) => {
				// The needs-casters scope is already filtered to casterless parts,
				// so the "[needs a caster]" tag there would just be noise.
				const tag = scope === "all" ? casterTag(part) : "";
				return (
					seshMatchLine({
						matchNumber: match.match_number,
						versus: vs(match),
						partNumber,
						split,
						scheduledAt: part.scheduled_at,
					}) + tag
				);
			});
		if (scope === "needs-casters") {
			return (
				"Matches needing casters\n\n" +
				(scheduled.length ? scheduled.join("\n") : "(none — all covered)")
			);
		}
		// "To be scheduled" = matches still owing a time: never scheduled at
		// all; carrying a part without one yet (a split match heading into
		// "Part 2, time TBD" — see #91); or still pending after every sitting
		// aged out — the game didn't finish in its last session (a finished
		// match gets reported promptly), so it owes a next sitting without the
		// TO having to add a blank part by hand. A match with a sitting still
		// ahead or plausibly live doesn't belong here. The part tag mirrors the
		// "Upcoming" lines: shown for any split match, including the synthetic
		// next part (it is by definition part 2+).
		const unscheduled = data.matches
			.filter((m) => m.status === "pending" && m.slot_b_id != null)
			.sort((a, b) => (a.match_number ?? 0) - (b.match_number ?? 0))
			.flatMap((m) => {
				// Every line in this block is the same match with no time, so only
				// the part tag varies — bind the match once rather than repeating it
				// per branch.
				const line = (partNumber: number, split: boolean) =>
					seshMatchLine({
						matchNumber: m.match_number,
						versus: vs(m),
						partNumber,
						split,
					});
				const parts = matchParts(m);
				if (parts.length === 0) {
					return matchDisplayStatus(m) === "unscheduled"
						? [line(1, false)]
						: [];
				}
				const split = parts.length >= 2;
				// An open part is one with no usable time — partInstant's answer, not
				// a raw null check, so a part carrying an unparseable time lands here
				// instead of falling through both this branch and owedPartNumber
				// (which reads the same helper) and vanishing from the post.
				const open = parts
					.map((part, i) => ({ part, partNumber: i + 1 }))
					.filter(({ part }) => partInstant(part) == null)
					.map(({ partNumber }) => line(partNumber, split));
				if (open.length > 0) return open;
				const next = owedPartNumber(m);
				return next != null ? [line(next, true)] : [];
			});

		const blocks = [
			"Upcoming matches\n\n" +
				(scheduled.length ? scheduled.join("\n") : "(none scheduled)"),
		];
		if (unscheduled.length) {
			blocks.push("To be scheduled\n\n" + unscheduled.join("\n"));
		}
		return blocks.join("\n\n");
	}

	// View control. The view is deep-linkable via ?view= (defaults stay out of the
	// URL; state changes replace, not push, history). The active clock comes from
	// the layout's shared context — the header toggle owns it and persists the
	// choice — and is reflected into ?zone= below, so a link can also point at a
	// given clock.
	const params = new URLSearchParams(page.url.search);
	const VIEWS = ["live", "calendar", "cast", "all"] as const;
	type MatchesView = (typeof VIEWS)[number];
	const initialView = VIEWS.find((v) => v === params.get("view")) ?? "live";
	let view = $state<MatchesView>(initialView);
	const clock = getZoneClock();
	// The three table views, in the segmented switch below. Calendar is not one
	// of them: it is a button of its own on the right, so while it is open the
	// switch shows no pressed segment at all (value null parks its thumb) —
	// which is also what the annotation is for, since the switch's key type is
	// the three table views and not every MatchesView.
	type MatchesTableView = Exclude<MatchesView, "calendar">;
	const VIEW_SEGMENTS: { key: MatchesTableView; label: string }[] = [
		{ key: "live", label: "Upcoming" },
		{ key: "cast", label: "Casts" },
		{ key: "all", label: "All" },
	];
	// The Calendar button's own tokens — a single cell rather than a segment, so
	// it carries its own border and its own pressed fill.
	const calendarTriggerClass =
		"relative z-10 cursor-pointer px-3 py-1.5 text-center text-xs font-bold text-tan transition-colors";

	// --- Free-text search, shared across the three table views (live/all/cast)
	// via the collapsible control in the page header. Persists as you switch tabs,
	// so it always filters whichever match table is open.
	let searchTerm = $state("");

	// --- Sort state for the All tab, following the Cities pattern. Status/bracket
	// faceting was retired in favour of the view tabs; richer filters return in a
	// later pass. (Search lives in `searchTerm` above, not here — it's cross-view.)
	let tableState = $state<MatchTableState>({ ...DEFAULT_MATCHES_TABLE_STATE });

	// Reflect the current view/zone into the URL (defaults omitted) so the
	// address bar is always a shareable deep link to the tab/clock on screen.
	$effect(() => {
		// Build the query from plain string parts rather than a mutable
		// URLSearchParams — svelte/prefer-svelte-reactivity flags the built-in
		// class inside an effect. Every value is a closed enum of URL-safe
		// characters, so no encoding is needed.
		const parts: string[] = [];
		if (view !== "live") parts.push(`view=${view}`);
		if (clock.zone !== "local") parts.push(`zone=${clock.zone}`);
		const search = parts.join("&");
		const target = `${page.url.pathname}${search ? `?${search}` : ""}`;
		if (`${page.url.pathname}${page.url.search}` !== target) {
			// Same-page sync via goto — the app's navigation primitive (see the URL
			// writers in the stats/games tables): replaceState so toggles don't stack
			// history, keepFocus/noScroll so they don't jump the page or drop focus.
			// The [slug] layout load reads only route params, never the query string,
			// so this updates the address bar without refetching. resolve() brands
			// typed routes and can't express a dynamic query string, matching the
			// precedent in upload/+page.svelte.
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- dynamic query string; resolve()'s branded types don't admit it
			void goto(target, {
				replaceState: true,
				keepFocus: true,
				noScroll: true,
			});
		}
	});

	// --- Live & Upcoming tab: live sittings (badged) + upcoming, from the shared
	// definition the overview panel uses. Part-row granularity, soonest-first —
	// a schedule, not a sortable table. Reactive via nowMs().
	const liveUpcoming = $derived(liveAndUpcoming(data.matches, nowMs()));
	const liveUpcomingRows = $derived<MatchRow[]>([
		...liveUpcoming.live,
		...liveUpcoming.upcoming,
	]);
	// The header search filters this view too; the filtered list keeps the same
	// row objects, so the reference-identity LIVE badge below still matches.
	const filteredLiveUpcomingRows = $derived(
		searchTerm
			? liveUpcomingRows.filter((r) =>
					matchRowMatchesSearch(r, searchTerm, slotMaps.labels),
				)
			: liveUpcomingRows,
	);
	// Reference-identity set for the LIVE badge (rows reuse the same objects).
	const liveSet = $derived(new Set<MatchRow>(liveUpcoming.live));

	// --- All tab: every non-bye match (one row each), search-filtered and sorted
	// through the shared matches-table helpers so the comparator + search rule
	// stay one definition across every match surface. tableEligibleRows is the
	// unfiltered census (the count denominator).
	const tableEligibleRows = $derived(toMatchRows(data.matches));
	const sortCtx = $derived<MatchSortContext>({
		slotLabels: slotMaps.labels,
	});
	const allRows = $derived.by(() => {
		let list = tableEligibleRows;
		if (searchTerm) {
			list = list.filter((r) =>
				matchRowMatchesSearch(r, searchTerm, slotMaps.labels),
			);
		}
		return sortMatchRows(
			list,
			tableState.sortColumn,
			tableState.sortDirection,
			sortCtx,
		);
	});

	// The columns the matches page shows, in order (shared by both list tabs).
	const matchColumns = pickColumns(["time", "matchup", "broadcast", "actions"]);

	// --- Match card, anchored at the click point (see MatchDetailPopover).
	// detailMatch resolves live from the match list so an edit reflects at once.
	// Every surface here — both tables, the Cast view, the calendar chips — hands
	// back a match id rather than the match, so `pick` takes the id.
	let detailMatchId = $state<string | null>(null);
	let detailAnchor = $state<Measurable | null>(null);
	const detailMatch = $derived(
		detailMatchId
			? (data.matches.find((m) => m.match_id === detailMatchId) ?? null)
			: null,
	);

	function pick(matchId: string, e: MouseEvent) {
		detailAnchor = pointerAnchor(e);
		detailMatchId = matchId;
	}

	// Admin substitute, threaded into the match card (parity with the overview
	// page's handler). Renames the slot's occupant and refreshes via invalidate.
	async function substituteSlot(
		slotId: string,
		// undefined when the occupant handle was left unchanged — omitted from
		// the patch so the worker leaves the occupant link intact.
		newUsername: string | undefined,
		userId: string | null = null,
	) {
		if (newUsername !== undefined && !newUsername.trim()) return;
		try {
			await cloudApi.patchSlot(data.tournament.tournament_id, slotId, {
				...(newUsername !== undefined
					? { discord_username: newUsername.trim() }
					: {}),
				...(userId ? { user_id: userId } : {}),
			});
			toast.info(
				newUsername !== undefined
					? `Substituted slot to ${newUsername}`
					: "Updated slot",
			);
			await invalidateAll();
		} catch (err) {
			toast.error(err instanceof ApiError ? err.message : "Action failed");
		}
	}

	// --- Calendar. The grid is plain calendar dates; only which day cell an
	// event lands in depends on the zone (via scheduledDayKey). The month is a
	// zone-independent label. UTC-based Date math avoids local-offset surprises.
	const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
	const pad = (n: number) => String(n).padStart(2, "0");

	// Seed the calendar on the current month. (It used to open on the earliest
	// scheduled match's month, but a single stray/mis-dated match — e.g. one set
	// to the wrong year — could park the calendar on an empty month far from the
	// real schedule, hiding every other match behind the month pager.)
	function initialMonth(): { year: number; month: number } {
		const now = new Date();
		return { year: now.getFullYear(), month: now.getMonth() };
	}
	let monthCursor = $state(initialMonth());

	function stepMonth(delta: number) {
		const d = new Date(
			Date.UTC(monthCursor.year, monthCursor.month + delta, 1),
		);
		monthCursor = { year: d.getUTCFullYear(), month: d.getUTCMonth() };
	}

	const monthLabel = $derived(
		new Date(
			Date.UTC(monthCursor.year, monthCursor.month, 1),
		).toLocaleDateString("en-US", {
			month: "long",
			year: "numeric",
			timeZone: "UTC",
		}),
	);

	const eventsByDay = $derived.by(() => {
		const byDay: Record<string, NumberedPart[]> = {};
		for (const np of partition.scheduled) {
			const key = scheduledDayKey(np.part.scheduled_at, clock.zone);
			if (!key) continue;
			(byDay[key] ??= []).push(np);
		}
		return byDay;
	});

	const calendarCells = $derived.by(() => {
		const { year, month } = monthCursor;
		const firstWeekday = new Date(Date.UTC(year, month, 1)).getUTCDay();
		const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
		const cells: ({ day: number; key: string } | null)[] = [];
		for (let i = 0; i < firstWeekday; i++) cells.push(null);
		for (let d = 1; d <= daysInMonth; d++) {
			cells.push({ day: d, key: `${year}-${pad(month + 1)}-${pad(d)}` });
		}
		while (cells.length % 7 !== 0) cells.push(null);
		return cells;
	});

	// Compact matchup for calendar chips.
	function shortMatchup(m: TournamentMatch): string {
		return matchupLabel(
			m,
			(side) => matchSlotDisplayName(m, side, slotMaps.labels) ?? "—",
		);
	}
</script>

<!-- Controls card: title + copy tools (left), the Upcoming/Casts/All view
     toggle (center), Calendar (right). The UTC/Local clock now lives in
     the top-right action cluster with Links/Settings. On a phone a third of
     the row is too narrow for the toggle's labels, so the toggle takes a
     full-width row of its own under the title and Calendar. -->
<div
	class="mb-4 grid grid-cols-3 items-center gap-3 rounded-lg px-3 py-2 max-sm:grid-cols-[auto_minmax(0,1fr)]"
	style="background-color: rgb(var(--color-surface-raised));"
>
	<div class="flex items-center gap-2 justify-self-start">
		<h1 class="text-lg font-bold text-tan">Matches</h1>
		{#if isAdmin}
			<CopyButton
				text={seshText}
				label="Copy upcoming (sesh)"
				title="Copy upcoming scheduled matches (soonest first) with Discord timestamps and caster status, for a sesh.fyi / Discord post"
				class="inline-flex items-center justify-center rounded border border-surface p-1 text-tan transition-colors hover:bg-surface-hover hover:text-orange"
			>
				{#snippet children(copied)}
					{#if copied}
						<svg
							xmlns="http://www.w3.org/2000/svg"
							class="h-4 w-4"
							fill="none"
							viewBox="0 0 24 24"
							stroke="currentColor"
							stroke-width="2"
							aria-hidden="true"
						>
							<path
								stroke-linecap="round"
								stroke-linejoin="round"
								d="M5 13l4 4L19 7"
							/>
						</svg>
					{:else}
						<svg
							xmlns="http://www.w3.org/2000/svg"
							class="h-4 w-4"
							fill="none"
							viewBox="0 0 24 24"
							stroke="currentColor"
							stroke-width="2"
							aria-hidden="true"
						>
							<path
								stroke-linecap="round"
								stroke-linejoin="round"
								d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-3 7h3m-3 4h3m-6-4h.01M9 16h.01"
							/>
						</svg>
					{/if}
				{/snippet}
			</CopyButton>
		{/if}
		{#if isAdmin && view === "cast"}
			<CopyButton
				text={() => seshText("needs-casters")}
				label="Copy matches needing casters"
				title="Copy upcoming matches that still need a caster (soonest first) with Discord timestamps"
				class="inline-flex items-center justify-center rounded border border-surface p-1 text-tan transition-colors hover:bg-surface-hover hover:text-orange"
			>
				{#snippet children(copied)}
					{#if copied}
						<svg
							xmlns="http://www.w3.org/2000/svg"
							class="h-4 w-4"
							fill="none"
							viewBox="0 0 24 24"
							stroke="currentColor"
							stroke-width="2"
							aria-hidden="true"
						>
							<path
								stroke-linecap="round"
								stroke-linejoin="round"
								d="M5 13l4 4L19 7"
							/>
						</svg>
					{:else}
						<svg
							xmlns="http://www.w3.org/2000/svg"
							class="h-4 w-4"
							fill="none"
							viewBox="0 0 24 24"
							stroke="currentColor"
							stroke-width="2"
							aria-hidden="true"
						>
							<path
								stroke-linecap="round"
								stroke-linejoin="round"
								d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
							/>
							<path
								stroke-linecap="round"
								stroke-linejoin="round"
								d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"
							/>
						</svg>
					{/if}
				{/snippet}
			</CopyButton>
		{/if}
	</div>
	<!-- View toggle (Upcoming / Casts / All), centered. Calendar is its own
	     button on the right, so when it's active none of these read as pressed. -->
	<SegmentedSwitch
		items={VIEW_SEGMENTS}
		value={view === "calendar" ? null : view}
		onChange={(key) => (view = key)}
		ariaLabel="View"
		class="justify-self-center max-sm:order-last max-sm:col-span-2 max-sm:justify-self-stretch"
	/>

	<!-- Right cluster: search + Calendar toggle. (The UTC/Local clock moved
	     to the top-right action cluster.) -->
	<div
		class="flex items-center gap-2 justify-self-end max-sm:justify-end max-sm:justify-self-stretch"
	>
		<!-- Header search: an icon that expands inline to filter whichever
		     match table is open (live/all/cast). Hidden in the calendar view,
		     which is not a table. Shares searchTerm across the tabs. -->
		{#if view !== "calendar"}
			<CollapsibleSearch
				bind:value={searchTerm}
				class="w-44 max-w-full"
				ariaLabel="Search matches"
			/>
		{/if}
		<!-- Calendar: its own single-cell toggle, pressed in the calendar view. -->
		<button
			type="button"
			class="{calendarTriggerClass} inline-flex items-center justify-center gap-1.5 rounded-lg border-2 border-surface"
			style:background-color={view === "calendar"
				? "rgb(var(--color-surface-raised))"
				: "rgb(var(--color-surface))"}
			aria-pressed={view === "calendar"}
			onclick={() => (view = "calendar")}
		>
			<svg
				xmlns="http://www.w3.org/2000/svg"
				class="h-3.5 w-3.5 opacity-80"
				fill="none"
				viewBox="0 0 24 24"
				stroke="currentColor"
				stroke-width="2"
				aria-hidden="true"
			>
				<path
					stroke-linecap="round"
					stroke-linejoin="round"
					d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"
				/>
			</svg>
			Calendar
		</button>
	</div>
</div>

<div class="view-stack">
	{#key view}
		<div
			class="view-pane"
			in:fade={{ duration: 200 }}
			out:fade={{ duration: 200 }}
		>
			{#if view === "live"}
				<!-- Live & Upcoming: live sittings (badged) followed by the
				     upcoming schedule, soonest-first. A schedule, not a sortable
				     table — no headers to sort, no filters. -->
				<MatchTable
					columns={matchColumns}
					rows={filteredLiveUpcomingRows}
					zone={clock.zone}
					tournament={data.tournament}
					{user}
					slotLabels={slotMaps.labels}
					slotUserIds={slotMaps.userIds}
					slotSlugs={slotMaps.slugs}
					slotAvatars={slotMaps.avatars}
					{isAdmin}
					isLive={(row) => liveSet.has(row)}
					onRowClick={(m, e) => pick(m.match_id, e)}
					stickyHeader
					emptyMessage="No live or upcoming matches."
				/>
			{:else if view === "all"}
				<!-- All matches, one row each — every status, unscheduled
				     included. Column sort here; search lives in the header cluster
				     (shared across views). The census reflects the active filter. -->
				<div class="mb-3 flex flex-wrap items-center gap-3">
					<span class="text-xs text-tan opacity-70"
						>{allRows.length} / {tableEligibleRows.length} matches</span
					>
				</div>

				<MatchTable
					columns={matchColumns}
					rows={allRows}
					zone={clock.zone}
					tournament={data.tournament}
					{user}
					slotLabels={slotMaps.labels}
					slotUserIds={slotMaps.userIds}
					slotSlugs={slotMaps.slugs}
					slotAvatars={slotMaps.avatars}
					{isAdmin}
					sortColumn={tableState.sortColumn}
					sortDirection={tableState.sortDirection}
					onSort={(key) => toggleMatchSort(tableState, key)}
					onRowClick={(m, e) => pick(m.match_id, e)}
					stickyHeader
				/>
			{:else if view === "cast"}
				<CastView
					matches={data.matches}
					tournament={data.tournament}
					zone={clock.zone}
					{user}
					slotLabels={slotMaps.labels}
					slotUserIds={slotMaps.userIds}
					slotSlugs={slotMaps.slugs}
					slotAvatars={slotMaps.avatars}
					{isAdmin}
					search={searchTerm}
					onOpenMatch={(m, e) => pick(m.match_id, e)}
				/>
			{:else}
				<!-- Monthly calendar. -->
				<section
					class="mb-6 rounded-lg p-4"
					style="background-color: rgb(var(--color-surface));"
				>
					<div class="mb-3 flex items-center justify-between gap-3">
						<button
							type="button"
							class="rounded border border-tan px-2.5 py-1 text-xs text-tan opacity-80 transition-opacity hover:opacity-100"
							onclick={() => stepMonth(-1)}
							aria-label="Previous month"
						>
							‹ Prev
						</button>
						<h2 class="text-sm font-bold text-tan">{monthLabel}</h2>
						<button
							type="button"
							class="rounded border border-tan px-2.5 py-1 text-xs text-tan opacity-80 transition-opacity hover:opacity-100"
							onclick={() => stepMonth(1)}
							aria-label="Next month"
						>
							Next ›
						</button>
					</div>

					<div class="grid grid-cols-7 gap-1">
						{#each WEEKDAYS as wd (wd)}
							<div
								class="px-1 py-1 text-center text-[11px] font-bold uppercase text-tan opacity-60"
							>
								{wd}
							</div>
						{/each}
						{#each calendarCells as cell, i (i)}
							{#if cell === null}
								<div
									class="min-h-[5rem] rounded-lg"
									style="background-color: rgb(var(--color-surface-sunken));"
								></div>
							{:else}
								{@const events = eventsByDay[cell.key] ?? []}
								<div
									class="flex min-h-[5rem] flex-col gap-1 rounded-lg p-1.5"
									style="background-color: rgb(var(--color-surface-raised));"
								>
									<span class="text-[11px] font-bold text-tan opacity-70">
										{cell.day}
									</span>
									<!-- Key by match+part: part ids are only unique within a
									     match (the 0029 backfill mints "p1" per migrated match). -->
									{#each events as np (`${np.match.match_id}:${np.part.id}`)}
										<button
											type="button"
											class="flex flex-col rounded px-1.5 py-1 text-left text-[11px] text-tan transition-colors hover:bg-track"
											style="background-color: rgb(var(--color-surface));"
											onclick={(e) => pick(np.match.match_id, e)}
										>
											<span class="font-bold"
												>{formatScheduledTimeInZone(
													np.part.scheduled_at,
													clock.zone,
													use12Hour,
												)}{#if np.split}<span
														class="ml-1 font-normal opacity-60"
														>· Pt {np.partNumber}</span
													>{/if}</span
											>
											<span class="truncate opacity-80"
												>{shortMatchup(np.match)}</span
											>
										</button>
									{/each}
								</div>
							{/if}
						{/each}
					</div>
				</section>
			{/if}
		</div>
	{/key}
</div>

<!-- Match card, anchored at the click point and shared by every view. -->
<MatchDetailPopover
	match={detailMatch}
	anchor={detailAnchor}
	tournament={data.tournament}
	slotLabels={slotMaps.labels}
	slotUserIds={slotMaps.userIds}
	slotSlugs={slotMaps.slugs}
	slotAvatars={slotMaps.avatars}
	slotSchedulingZones={slotMaps.schedulingZones}
	{user}
	onSubstitute={isAdmin ? substituteSlot : undefined}
	onClose={() => (detailMatchId = null)}
/>

<style>
	/* Crossfade the two views: both panes share the grid cell so the outgoing
	   and incoming overlap in place (no transform, nothing shifts). Mirrors the
	   overview page's bracket/standings switch. */
	.view-stack {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
	}

	.view-stack > :global(.view-pane) {
		grid-area: 1 / 1;
		min-width: 0;
	}
</style>
