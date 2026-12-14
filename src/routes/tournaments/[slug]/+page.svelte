<script lang="ts">
	import { untrack } from "svelte";
	import { fade } from "svelte/transition";
	import { invalidateAll, pushState } from "$app/navigation";
	import { resolve } from "$app/paths";
	import { page } from "$app/state";
	import {
		ApiError,
		cloudApi,
		type Division,
		type SlotStanding,
		type TournamentMatch,
		type UserMe,
	} from "$lib/api-cloud";
	import ProfileLink from "$lib/ProfileLink.svelte";
	import { synthesizeChampionshipPlaceholders } from "$lib/tournament/bracket-placeholders";
	import ChampionshipBracketTree from "$lib/tournament/ChampionshipBracketTree.svelte";
	import ChampionshipRoundList from "$lib/tournament/ChampionshipRoundList.svelte";
	import ChampionshipStandings from "$lib/tournament/ChampionshipStandings.svelte";
	import PickPreferenceNote from "$lib/tournament/PickPreferenceNote.svelte";
	import MatchPopover from "$lib/tournament/MatchPopover.svelte";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";
	import UserAutocomplete from "$lib/ui/UserAutocomplete.svelte";
	import { COARSE_TAP_TARGET } from "$lib/ui/classes";
	import SlotTimezoneCell from "$lib/tournament/SlotTimezoneCell.svelte";
	import SlotUsernameCell from "$lib/tournament/SlotUsernameCell.svelte";
	import SwissFlowBracket from "$lib/tournament/SwissFlowBracket.svelte";
	import SwissRoundList from "$lib/tournament/SwissRoundList.svelte";
	import SwissStandings from "$lib/tournament/SwissStandings.svelte";
	import { matchSlotOutcome } from "$lib/tournament/match-occupant";
	import TournamentHeader from "$lib/tournament/TournamentHeader.svelte";
	import TournamentNextMatchPanel from "$lib/tournament/TournamentNextMatchPanel.svelte";
	import TournamentUpNextPanel from "$lib/tournament/TournamentUpNextPanel.svelte";
	import { buildSlotMaps } from "$lib/tournament/slot-identity";
	import {
		projectSwissDivision,
		type SwissProjection,
	} from "$lib/tournament/projected-totals";
	import {
		headerStatusMeta,
		type HeaderHero,
	} from "$lib/tournament/header-status";
	import { getZoneClock } from "$lib/tournament/zone-context.svelte";
	import { mapScriptLabel } from "$lib/tournament/map-scripts";
	import {
		distinguishingOptions,
		mapPoolLabel,
		poolEntryById,
	} from "$lib/tournament/map-script-options";
	import TournamentConfigurationPanel from "$lib/tournament/TournamentConfigurationPanel.svelte";
	import TournamentMapsPanel from "$lib/tournament/TournamentMapsPanel.svelte";
	import TournamentOverviewPanel from "$lib/tournament/TournamentOverviewPanel.svelte";
	import Popover from "$lib/ui/Popover.svelte";
	import { Tabs } from "bits-ui";
	import { confirmDialog } from "$lib/ui/confirm";
	import { toast } from "$lib/ui/toast";
	import RadioGroup from "$lib/ui/RadioGroup.svelte";
	import RadioItem from "$lib/ui/RadioItem.svelte";
	import SegmentedSwitch from "$lib/ui/SegmentedSwitch.svelte";
	import { phoneLayout } from "$lib/ui/phone-layout.svelte";
	import { turnCount } from "$lib/utils/formatting";
	import type { PageData } from "./$types";

	let { data }: { data: PageData } = $props();

	const isAdmin = $derived(data.tournament.is_viewer_admin === true);
	const user = $derived(page.data.user as UserMe | null);

	// The Live & Upcoming panel is the only time-bearing content on this page, so
	// it's shown (and its clock toggle offered) only while the tournament is
	// running. Setup/complete have no schedule to clock.
	const showLiveMatches = $derived(
		data.tournament.status === "swiss" ||
			data.tournament.status === "championship",
	);

	// Active clock for the Live & Upcoming panel, read from the layout's shared
	// context so it stays in lockstep with the header's top-right toggle and
	// doesn't re-initialise when arriving from another tab.
	const clock = getZoneClock();

	// (swissView is initialised below instead of here, beside its championship
	// sibling: its default reads openMatchId, which isn't declared yet.)
	let championshipView = $state<"diagram" | "standings">("diagram");

	// On a phone (#454) the championship and the two divisions are one at a
	// time, picked on a segmented switch, and each bracket is a list of rounds
	// (ChampionshipRoundList, SwissRoundList). The switch opens on the
	// championship once there is one. Its labels wrap: a division's name is
	// the admin's to choose and can be far wider than a third of the screen.
	const phone = $derived(phoneLayout.current);
	type PhoneSection = Division | "championship";
	const phoneSections = $derived<{ key: PhoneSection; label: string }[]>([
		...(["A", "B"] as const)
			.filter((d) => data.standings.divisions[d].standings.length > 0)
			.map((d) => ({ key: d, label: data.standings.divisions[d].name })),
		...(data.bracket.rounds.length > 0
			? [{ key: "championship" as const, label: "Championship" }]
			: []),
	]);
	let phoneSection = $state<PhoneSection>(
		untrack(() => (data.bracket.rounds.length > 0 ? "championship" : "A")),
	);
	// Segmented switch: the triggers are transparent text laid over a sliding
	// highlight thumb (see each Tabs.List), so the lit surface-raised segment animates
	// across rather than the fill swapping. text-center + the grid-cols-2 track
	// keep both halves equal width so the half-width thumb lands on each.
	const viewTriggerClass =
		"relative z-10 cursor-pointer px-3 py-1.5 text-center text-xs font-bold text-tan transition-colors";

	// Self-signup state. viewerSlot drives the "you're signed up" strip
	// (non-null → strip + Withdraw); canSignUp drives the "Sign up" CTA
	// (any viewer who hasn't signed up yet, on a setup-phase tournament with
	// signups open). A signed-out viewer gets the CTA too, and it opens the
	// sign-in dialog (SignupPopover). Admins are included so they can sign
	// themselves up and preview the signup form; the backend signup handler
	// imposes no admin restriction either.
	const viewerSlot = $derived(data.tournament.viewer_slot);
	const canSignUp = $derived(
		data.tournament.status === "setup" &&
			data.tournament.signups_open &&
			viewerSlot === null,
	);

	// Swiss-phase matches, filtered per division. The flow bracket needs
	// only its own division's matches so the (W, L) record walk doesn't
	// mix slots from the parallel division.
	function swissMatchesFor(division: Division): TournamentMatch[] {
		return data.matches.filter(
			(m) => m.phase === "swiss" && m.division === division,
		);
	}

	const matchesByDivision = $derived({
		A: swissMatchesFor("A"),
		B: swissMatchesFor("B"),
	});

	// slot_id → its current pending-opponent slot_id across swiss pending
	// matches. Feeds the SwissStandings swap picker ("vs <opponent>" labels,
	// excluding a player's own opponent) and the swap confirm sentence. A bye
	// has no slot_b, so a bye recipient never appears here.
	const swissOpponentBySlot = $derived.by(() => {
		const map: Record<string, string> = {};
		for (const m of data.matches) {
			if (m.phase !== "swiss" || m.status !== "pending" || !m.slot_b_id)
				continue;
			map[m.slot_a_id] = m.slot_b_id;
			map[m.slot_b_id] = m.slot_a_id;
		}
		return map;
	});

	// Late-pairing support: per division, the current open Swiss round (the
	// highest-numbered one — earlier rounds are complete by construction) and
	// which active slots have no match in it. Only a mid-round reinstate
	// produces such slots, so for most tournaments these maps are empty and
	// no Pair affordance renders.
	function openRoundInfoFor(division: Division): {
		roundId: string | null;
		roundNumber: number | null;
		unpaired: Record<string, boolean>;
	} {
		const div = matchesByDivision[division];
		if (data.tournament.status !== "swiss" || div.length === 0) {
			return { roundId: null, roundNumber: null, unpaired: {} };
		}
		const maxRound = Math.max(...div.map((m) => m.round_number ?? 0));
		const inRound = div.filter((m) => m.round_number === maxRound);
		// No pending match in the highest round usually means the division's
		// Swiss is finished. It can also be a rare still-open round whose
		// matches all decided without a report (bye-only, mass-forfeit) —
		// the client can't tell the two apart (no rounds list is loaded), so
		// Pair hides in both. Fails safe: the server would accept a valid
		// add we don't offer, never the reverse.
		if (inRound.every((m) => m.status !== "pending")) {
			return { roundId: null, roundNumber: null, unpaired: {} };
		}
		const paired = new Set(inRound.flatMap((m) => [m.slot_a_id, m.slot_b_id]));
		const unpaired: Record<string, boolean> = {};
		for (const s of data.standings.divisions[division].standings) {
			if (!paired.has(s.slot_id)) unpaired[s.slot_id] = true;
		}
		return {
			roundId: inRound[0].round_id ?? null,
			roundNumber: maxRound,
			unpaired,
		};
	}
	const openRoundByDivision = $derived({
		A: openRoundInfoFor("A"),
		B: openRoundInfoFor("B"),
	});

	const hasAnyStandings = $derived(
		data.standings.divisions.A.standings.length > 0 ||
			data.standings.divisions.B.standings.length > 0,
	);

	// Slot identity maps. Union of swiss standings (per-division) and
	// championship bracket slots — a slot can appear in both during the
	// championship phase. Consumed by the match popover and slotLabelFor.
	const slotMaps = $derived(buildSlotMaps(data.standings, data.bracket));
	// Admin-only signup answers (timezone/availability), for the Copy DM tool.
	const slotSchedulingZones = $derived(slotMaps.schedulingZones);
	const slotLabels = $derived(slotMaps.labels);
	const slotUserIds = $derived(slotMaps.userIds);
	const slotSlugs = $derived(slotMaps.slugs);
	const slotAvatars = $derived(slotMaps.avatars);

	// --- Match modal state. pushState is shallow routing — page.url updates
	// in the browser but page.state is the actually-reactive source. So we
	// stash the open match_id under page.state.match (reactive), with a
	// fallback to page.url.searchParams for the initial-load case (deep
	// link or post-upload redirect where page.state hasn't been populated
	// yet). page.state.match === null is the explicit "closed" sentinel
	// after a user action; undefined means "fall through to URL".

	const openMatchId = $derived.by(() => {
		const stateValue = (page.state as { match?: string | null }).match;
		if (stateValue === null) return null;
		if (typeof stateValue === "string") return stateValue;
		return page.url.searchParams.get("match");
	});
	// Client-synthesized placeholder cells for future championship rounds the
	// backend hasn't generated yet (final between two semis before both
	// semis report, etc.). The Next Match panel reads the flat list (a player
	// who's advanced into an ungenerated cell still gets a row); currentMatch
	// looks them up by synthetic match_id.
	const placeholders = $derived(
		synthesizeChampionshipPlaceholders(data.bracket),
	);
	const placeholderById = $derived.by(() => {
		const out: Record<string, TournamentMatch> = {};
		for (const m of placeholders) out[m.match_id] = m;
		return out;
	});
	const currentMatch = $derived(
		openMatchId
			? (data.matches.find((m) => m.match_id === openMatchId) ??
					placeholderById[openMatchId] ??
					null)
			: null,
	);

	// Per-division Swiss view toggle: the bracket diagram and the standings table
	// occupy one card and are switched (not stacked) to tighten the page. Each
	// division keeps its own selection so A and B flip independently.
	// Once the championship is under way the Swiss rounds are settled, so the
	// standings are the more useful default for each group; the live bracket is
	// still one toggle away. untrack: this is a one-time initial default, not a
	// reactive binding (a later phase change shouldn't yank a user's toggle).
	//
	// Exception: a `?match=` deep link (the scheduling DM's) must land on a
	// mounted anchor. SwissFlowBracket is the only carrier of `data-match-id` for
	// Swiss and the toggle is a real {#if}/{:else}, so parking on standings would
	// leave the popover's customAnchor selector matching nothing — and bits-ui
	// resolves it once, in an effect tracking only the string, so a miss is
	// permanent and the card renders unanchored at the viewport origin. Reachable
	// during championship phase, whose start only requires the FINAL Swiss round
	// to have no pending matches.
	const defaultSwissView = untrack(() => {
		if (data.tournament.status !== "championship") return "diagram";
		const target = openMatchId
			? data.matches.find((m) => m.match_id === openMatchId)
			: undefined;
		return target?.phase === "swiss" ? "diagram" : "standings";
	});
	let swissView = $state<Record<Division, "diagram" | "standings">>({
		A: defaultSwissView,
		B: defaultSwissView,
	});

	function openMatch(matchId: string) {
		const base = resolve("/tournaments/[slug]", {
			slug: data.tournament.slug,
		});
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolve() result composed with a query string; rule doesn't see resolve() through the local var
		pushState(`${base}?match=${encodeURIComponent(matchId)}`, {
			match: matchId,
		});
	}

	function closeMatch() {
		pushState(resolve("/tournaments/[slug]", { slug: data.tournament.slug }), {
			match: null,
		});
	}

	// If the URL references a match that doesn't exist in our match list
	// (stale link, cascade delete during edit), strip the param so the
	// closed-modal state is reflected in the URL.
	$effect(() => {
		if (openMatchId && !currentMatch) closeMatch();
	});

	// Side the match popover opens toward: away from the clicked cell. A cell in
	// the left half of the viewport opens the popover to its right and vice
	// versa, so the detail never covers the part of the bracket you're looking
	// at. floating-ui still flips as a fallback when the chosen side won't fit.
	let matchSide = $state<"left" | "right">("right");
	$effect(() => {
		if (!openMatchId) return;
		const el = document.querySelector(`[data-match-id="${openMatchId}"]`);
		if (!(el instanceof HTMLElement)) return;
		// A `?match=` deep link (the scheduling DM's) opens the card against a
		// cell the page has never scrolled to, so the card lands below the fold.
		// Left alone the browser reveals it by scrolling the DOCUMENT, which the
		// fixed-viewport shell (+layout.svelte: h-screen overflow-hidden) has no
		// room to absorb — the whole chrome slides up and the header clips, over
		// a bracket that never moved. Scrolling the cell ourselves moves the
		// inner container instead, the one actually built to scroll. Guarded on
		// visibility so a normal bracket click, whose cell is already on screen,
		// doesn't jolt the view it was aimed at.
		const initial = el.getBoundingClientRect();
		if (initial.top < 0 || initial.bottom > window.innerHeight) {
			el.scrollIntoView({ block: "center" });
		}
		// Re-measured: the side is chosen from where the cell ended up.
		const rect = el.getBoundingClientRect();
		const cellCenter = rect.left + rect.width / 2;
		matchSide = cellCenter < window.innerWidth / 2 ? "right" : "left";
	});

	// --- Admin action surface: busy gate + toast feedback + handlers.

	let busy = $state(false);

	const slotsA = $derived(data.standings.divisions.A.standings);
	const slotsB = $derived(data.standings.divisions.B.standings);

	const startReady = $derived(
		data.tournament.status === "setup" &&
			slotsA.length > 0 &&
			slotsB.length > 0,
	);

	// Both divisions must have played up to swiss_max_rounds with no
	// pending matches in their final round before championship is offered.
	// Derived from matches (no separate rounds load needed).
	function isDivisionSwissComplete(division: Division): boolean {
		const swissMatches = matchesByDivision[division];
		if (swissMatches.length === 0) return false;
		const maxRound = swissMatches.reduce(
			(acc, m) => Math.max(acc, m.round_number ?? 0),
			0,
		);
		if (maxRound < data.tournament.swiss_max_rounds) return false;
		const lastRound = swissMatches.filter((m) => m.round_number === maxRound);
		return !lastRound.some((m) => m.status === "pending");
	}
	const transitionReady = $derived(
		data.tournament.status === "swiss" &&
			isDivisionSwissComplete("A") &&
			isDivisionSwissComplete("B"),
	);

	// --- Header: status chip + per-status hero strip.

	const statusMeta = $derived(
		headerStatusMeta(data.tournament.status, data.tournament.signups_open),
	);

	// Roster size for the meta strip, mirroring the list endpoint's phase rule:
	// championship/complete count the bracket, otherwise the swiss roster.
	const playerCount = $derived(
		data.tournament.status === "championship" ||
			data.tournament.status === "complete"
			? data.tournament.slot_counts.championship ||
					data.tournament.slot_counts.swiss
			: data.tournament.slot_counts.swiss,
	);

	// Final-match outcome for the champion card. The final is the highest-
	// numbered championship round's decisive match; its winner is the champion
	// and the other slot the runner-up. Null fields until a winner is recorded.
	const championshipFinal = $derived.by(
		(): {
			champion: string | null;
			finalist: string | null;
			championUserId: string | null;
			championSlug: string | null;
			finalistUserId: string | null;
			finalistSlug: string | null;
			finalSummary: string | null;
		} => {
			const rounds = data.bracket.rounds;
			const empty = {
				champion: null,
				finalist: null,
				championUserId: null,
				championSlug: null,
				finalistUserId: null,
				finalistSlug: null,
				finalSummary: null,
			};
			if (rounds.length === 0) return empty;
			const finalRound = rounds.reduce((a, b) =>
				b.round_number > a.round_number ? b : a,
			);
			const finalMatch =
				finalRound.matches.find((m) => m.winner_slot_id) ??
				finalRound.matches[0] ??
				null;
			if (!finalMatch?.winner_slot_id) return empty;
			const loserId =
				matchSlotOutcome(finalMatch, "a") === "won"
					? finalMatch.slot_b_id
					: finalMatch.slot_a_id;

			// "Won the final on <map>[ in N turns]". Map name resolves from the
			// final's assigned pool instance (falling back to the bare script
			// label); the turn count only exists when a game was uploaded.
			const entry = poolEntryById(
				data.tournament.map_pool,
				finalMatch.map_pool_id,
			);
			const mapName = entry
				? mapPoolLabel(
						entry,
						distinguishingOptions(data.tournament.map_pool),
						false,
					)
				: finalMatch.map_script
					? mapScriptLabel(finalMatch.map_script)
					: null;
			const turns = finalMatch.total_turns ?? null;
			let finalSummary = "Won the final";
			if (mapName) finalSummary += ` on ${mapName}`;
			if (turns != null) finalSummary += ` in ${turnCount(turns)}`;

			// Ids (and the slugs that shape their URLs) resolve from the same live
			// slot maps the labels above do, so the hero's name and its link can't
			// name different people.
			return {
				champion: slotLabelFor(finalMatch.winner_slot_id),
				finalist: loserId ? slotLabelFor(loserId) : null,
				championUserId: slotUserIds[finalMatch.winner_slot_id] ?? null,
				championSlug: slotSlugs[finalMatch.winner_slot_id] ?? null,
				finalistUserId: loserId ? (slotUserIds[loserId] ?? null) : null,
				finalistSlug: loserId ? (slotSlugs[loserId] ?? null) : null,
				finalSummary,
			};
		},
	);

	const hero = $derived.by((): HeaderHero => {
		const t = data.tournament;
		switch (statusMeta.key) {
			case "setup":
				return { kind: "setup" };
			case "signups":
				return {
					kind: "signups",
					signedUp: t.slot_counts.swiss,
					divisionAName: t.division_a_name,
					divisionACount: t.slot_counts.swiss_by_division.A,
					divisionBName: t.division_b_name,
					divisionBCount: t.slot_counts.swiss_by_division.B,
				};
			case "complete":
				return {
					kind: "complete",
					...championshipFinal,
					fieldSize: data.bracket.slots.length,
				};
			case "in-progress": {
				// Whole-tournament tally: every generated match across both phases
				// (the matches load spans them), byes excluded — they auto-resolve
				// and were never played.
				const playable = data.matches.filter((m) => m.status !== "bye");
				const playedOverall = playable.filter(
					(m) => m.status !== "pending",
				).length;
				// Projected eventual total: existing matches + a census-walk of the
				// remaining Swiss rounds per division + the single-elimination
				// championship over every qualifier (Q − 1 matches). The walk
				// returns a min/max envelope (a cross-record floater game can swing
				// later rounds by one match); the display marks an open envelope
				// with "~".
				let remainingMin = 0;
				let remainingMax = 0;
				// The strip draws a not-yet-generated round at the FLOOR of that
				// round's own envelope, and the tally's denominator is the sum of
				// what the strip draws — a reader who counts marks and a reader who
				// reads the denominator have to land on the same number, which is
				// the miscount this strip exists to fix. Summing the envelope
				// instead would disagree either way: the per-round floors are
				// elementwise, so their sum is <= remainingMin <= any midpoint.
				let remainingFloor = 0;
				let qualifiersMin = 0;
				let qualifiersMax = 0;
				// Kept per division as well as summed: the lanes below size each
				// not-yet-generated round cell from that division's own walk, and
				// index it by the same `open` round the walk was built from — the
				// walk's index 0 IS round `open` + 1, so the two must agree.
				const swissProjections = {} as Record<
					"A" | "B",
					{ proj: SwissProjection; open: number }
				>;
				for (const div of ["A", "B"] as const) {
					const rows = data.standings.divisions[div].standings;
					const recBySlot = new Map(rows.map((r) => [r.slot_id, r]));
					const swissDiv = data.matches.filter(
						(m) => m.phase === "swiss" && m.division === div,
					);
					const currentRound = swissDiv.reduce(
						(acc, m) => Math.max(acc, m.round_number ?? 0),
						0,
					);
					const p = projectSwissDivision(
						rows
							.filter((r) => r.status === "active" && !r.withdrawn)
							.map((r) => ({ wins: r.wins, losses: r.losses })),
						swissDiv
							.filter((m) => m.status === "pending" && m.slot_b_id != null)
							.flatMap((m) => {
								const a = recBySlot.get(m.slot_a_id);
								const b = recBySlot.get(m.slot_b_id!);
								if (!a || !b) return [];
								return [
									[
										{ wins: a.wins, losses: a.losses },
										{ wins: b.wins, losses: b.losses },
									] as [
										{ wins: number; losses: number },
										{ wins: number; losses: number },
									],
								];
							}),
						Math.max(0, t.swiss_max_rounds - currentRound),
						{
							winsToAdvance: t.swiss_wins_to_advance,
							lossesToEliminate: t.swiss_losses_to_eliminate,
						},
						// Withdrawn advancers are NOT qualifiers: an admin-withdrawn
						// player won't play the bracket, and handleTransitionChampionship
						// excludes them from the seed list even when they clinched the
						// win threshold. Counting them here would over-size the
						// championship bar and run the tally one high per withdrawal.
						rows.filter((r) => r.status === "advanced" && !r.withdrawn).length,
					);
					swissProjections[div] = { proj: p, open: currentRound };
					remainingMin += p.remainingMin;
					remainingMax += p.remainingMax;
					remainingFloor += p.perRoundMin.reduce((acc, n) => acc + n, 0);
					qualifiersMin += p.qualifiersMin;
					qualifiersMax += p.qualifiersMax;
				}
				// Championship matches not yet generated: Q − 1 minus whatever the
				// bracket already holds (zero during Swiss).
				const champExisting = playable.filter(
					(m) => m.phase === "championship",
				).length;
				const champMin = Math.max(0, qualifiersMin - 1 - champExisting);
				const champMax = Math.max(0, qualifiersMax - 1 - champExisting);
				// The envelope, kept to decide whether the total is pinned down
				// ("~N" while it isn't).
				const projectedMin = playable.length + remainingMin + champMin;
				const projectedMax = playable.length + remainingMax + champMax;
				// The denominator itself is exactly what the strip draws: every
				// match that exists, plus each projected round at its floor, plus
				// the championship bar's own size. Counting the marks and reading
				// the denominator now land on the same number. It can never read
				// past 100% — playable.length alone already covers playedOverall —
				// and when the envelope is closed every per-round floor is that
				// round's exact count, so an exact tournament still shows an exact
				// total.
				const projectedTotal = playable.length + remainingFloor + champMin;

				// Swiss rounds generate per division, so the two can be split — one
				// division finishing round N and starting N+1 while the other is
				// still playing N. Each division gets its own lane: a cell per
				// Swiss round, every cell drawn as one mark per match. The lanes
				// merge into the single championship bar.
				const swiss = data.matches.filter((m) => m.phase === "swiss");
				const inSwiss = t.status === "swiss";
				const divisions = (["A", "B"] as const).map((div) => {
					const divMatches = swiss.filter((m) => m.division === div);
					const { proj, open } = swissProjections[div];
					const rounds = Array.from({ length: t.swiss_max_rounds }, (_, i) => {
						const inRound = divMatches.filter(
							(m) => m.round_number === i + 1 && m.status !== "bye",
						);
						// Rounds past the last generated one hold no matches to count,
						// so they take the census walk's size for that round — the FLOOR
						// of its envelope. A mark is countable now: drawing anything
						// above the floor puts a mark on the strip for a match that may
						// never be played, which is the miscount this strip exists to
						// fix. The floor can only under-draw, and a cell GAINING a mark
						// when its round generates reads as the field filling in, where
						// losing one reads as a game disappearing. Index 0 of the walk
						// is round `open` + 1, and `ahead` can't run off the end — the
						// walk was built with exactly `swiss_max_rounds - open` rounds.
						const ahead = i - open;
						const size = ahead >= 0 ? proj.perRoundMin[ahead] : inRound.length;
						return {
							done: inRound.filter((m) => m.status !== "pending").length,
							total: size,
							current: inSwiss && i + 1 === open,
							projected: ahead >= 0,
						};
					});
					const openRound = rounds[open - 1];
					const name = div === "A" ? t.division_a_name : t.division_b_name;
					return {
						label: inSwiss && open > 0 ? `${name} · Round ${open}` : name,
						reported: inSwiss ? (openRound?.done ?? 0) : 0,
						total: inSwiss ? (openRound?.total ?? 0) : 0,
						rounds,
					};
				});
				const champPlayable = playable.filter(
					(m) => m.phase === "championship",
				);
				const championship = {
					reported: champPlayable.filter((m) => m.status !== "pending").length,
					// Until the bracket exists, size the merged bar by the projection
					// so it renders as a stage-to-come rather than a done 0/0. The FLOOR
					// of the envelope, for the same reason a projected Swiss round takes
					// one: every mark here is countable too, so drawing above the floor
					// puts one on the strip for a match that may never be played. The
					// midpoint rounds up on an odd spread, so the bar drew the CEILING
					// and shed a mark whenever Swiss settled lower — a 30/26 field drew
					// 28 through three rounds and finished on 27. The tally counts this
					// same number, so the bar and the denominator agree.
					total: Math.max(champPlayable.length, champMin + champExisting),
					active: t.status === "championship",
					exact: champMin === champMax,
				};
				return {
					kind: "in-progress",
					divisions,
					championship,
					playedOverall,
					projectedTotal,
					projectedExact: projectedMin === projectedMax,
				};
			}
		}
	});

	async function withBusy<T>(
		op: () => Promise<T>,
		successMessage?: string,
	): Promise<T | null> {
		busy = true;
		try {
			const out = await op();
			if (successMessage) toast.info(successMessage);
			await invalidateAll();
			return out;
		} catch (err) {
			let message = "Action failed";
			if (err instanceof ApiError) {
				message = err.message + (err.code ? ` (${err.code})` : "");
			}
			toast.error(message);
			return null;
		} finally {
			busy = false;
		}
	}

	let newSlotUsername = $state("");
	let newSlotDivision = $state<Division>("A");
	// Set by UserAutocomplete when the admin picks a real user from
	// the dropdown; cleared if they edit the value afterward. Threads through
	// to the bulk-create payload so the worker pre-links the slot to the
	// canonical user without waiting for an OAuth-callback claim.
	let newSlotUserId = $state<string | null>(null);

	async function addSlot() {
		const username = newSlotUsername.trim();
		if (!username) return;
		const result = await withBusy(
			() =>
				cloudApi.bulkCreateSlots(data.tournament.tournament_id, [
					{
						division: newSlotDivision,
						discord_username: username,
						...(newSlotUserId ? { user_id: newSlotUserId } : {}),
					},
				]),
			`Added ${username} to division ${newSlotDivision}`,
		);
		if (result) {
			newSlotUsername = "";
			newSlotUserId = null;
		}
	}

	async function substituteSlot(
		slotId: string,
		// undefined when the occupant handle was left unchanged (e.g. an
		// answer-only edit) — omitted from the patch so the worker leaves the
		// occupant link intact. A string is a genuine substitution.
		newUsername: string | undefined,
		userId: string | null = null,
		// signup answer edited alongside the username on the slots panel.
		// undefined leaves the column untouched (the Swiss-standings call site
		// omits it); null clears it.
		answer?: string | null,
	) {
		if (newUsername !== undefined && !newUsername.trim()) return;
		await withBusy(
			() =>
				cloudApi.patchSlot(data.tournament.tournament_id, slotId, {
					...(newUsername !== undefined
						? { discord_username: newUsername.trim() }
						: {}),
					...(userId ? { user_id: userId } : {}),
					...(answer !== undefined ? { signup_answer: answer } : {}),
				}),
			newUsername !== undefined
				? `Substituted slot to ${newUsername}`
				: "Updated slot",
		);
	}

	// Set a seat's own timezone column. The signup picker needs setup +
	// signups_open, so from swiss onward this is the only writer there is —
	// it is how an organiser turns the answers they already have into zones
	// the DM can state an offset from, without waiting on 60-odd players.
	async function setSlotTimezone(slotId: string, zone: string | null) {
		await withBusy(
			() =>
				cloudApi.patchSlot(data.tournament.tournament_id, slotId, {
					timezone: zone,
				}),
			zone === null ? "Cleared timezone" : `Timezone set to ${zone}`,
		);
	}

	function slotLabelFor(slotId: string): string {
		return slotLabels[slotId] ?? `slot ${slotId.slice(0, 6)}`;
	}

	async function deleteSlot(slotId: string) {
		if (
			!(await confirmDialog({
				title: "Delete slot",
				message: `Delete slot ${slotLabelFor(slotId)}?`,
				confirmLabel: "Delete",
				destructive: true,
			}))
		)
			return;
		await withBusy(
			() => cloudApi.deleteSlot(data.tournament.tournament_id, slotId),
			"Deleted slot",
		);
	}

	async function withdrawSlot(slotId: string) {
		if (
			!(await confirmDialog({
				title: "Withdraw player",
				message: `Withdraw ${slotLabelFor(slotId)} from the tournament? They're removed from all future rounds and their current pending match (if any) is forfeited to their opponent. You can reinstate them later.`,
				confirmLabel: "Withdraw",
				destructive: true,
			}))
		)
			return;
		await withBusy(
			() => cloudApi.withdrawSlot(data.tournament.tournament_id, slotId),
			"Withdrew player",
		);
	}

	async function reinstateSlot(slotId: string) {
		await withBusy(
			() => cloudApi.reinstateSlot(data.tournament.tournament_id, slotId),
			"Reinstated player",
		);
	}

	// Trade the occupants of two swiss slots (identity moves; each seat keeps its
	// seed, division, and match history). The picker only surfaces eligible
	// same-division partners, so the server's guards are pre-satisfied — but it's
	// still authoritative on SLOT_HAS_RESULTS etc. if data changed under us.
	async function swapSlots(slotId: string, otherSlotId: string) {
		const aLabel = slotLabelFor(slotId);
		const bLabel = slotLabelFor(otherSlotId);
		const aOppId = swissOpponentBySlot[slotId];
		const bOppId = swissOpponentBySlot[otherSlotId];
		const aOpp = aOppId ? slotLabelFor(aOppId) : null;
		const bOpp = bOppId ? slotLabelFor(bOppId) : null;
		// Spell out the resulting matchups — the admin is really choosing who
		// plays whom, so the pending pairings after the swap are the point.
		const detail =
			aOpp && bOpp
				? ` ${aLabel}'s pending match (vs ${aOpp}) becomes ${bLabel} vs ${aOpp}; ${bLabel}'s (vs ${bOpp}) becomes ${aLabel} vs ${bOpp}.`
				: "";
		if (
			!(await confirmDialog({
				title: "Swap players",
				message: `Swap ${aLabel} and ${bLabel}?${detail} Seeds, divisions, and match history stay with each seat.`,
				confirmLabel: "Swap",
			}))
		)
			return;
		await withBusy(
			() =>
				cloudApi.swapSlots(data.tournament.tournament_id, slotId, otherSlotId),
			`Swapped ${aLabel} and ${bLabel}`,
		);
	}

	// Late pairing: pair two unpaired active slots into the division's open
	// round. The picker only surfaces eligible partners, so the server's
	// gates (ALREADY_PAIRED, SLOT_WITHDRAWN, SLOT_INACTIVE, ROUND_CLOSED)
	// are pre-satisfied — but stay authoritative if data changed under us.
	// Confirmed first: there is no un-add — a mistaken match blocks the
	// round until it's reported.
	async function addMatch(
		division: Division,
		slotId: string,
		otherSlotId: string,
	) {
		const info = openRoundByDivision[division];
		if (!info.roundId) return;
		const aLabel = slotLabelFor(slotId);
		const bLabel = slotLabelFor(otherSlotId);
		if (
			!(await confirmDialog({
				title: "Add match",
				message: `Add ${aLabel} vs ${bLabel} to round ${info.roundNumber}? The map is auto-assigned. This can't be undone — the round stays open until the match is reported.`,
				confirmLabel: "Add match",
			}))
		) {
			return;
		}
		await withBusy(
			() =>
				cloudApi.addRoundMatch(
					data.tournament.tournament_id,
					info.roundId!,
					slotId,
					otherSlotId,
				),
			`Added ${aLabel} vs ${bLabel}`,
		);
	}

	// Drag-and-drop reorder of swiss-phase slots (setup only). localOrder is
	// a writable derived: it re-projects from slotsA/slotsB whenever server
	// data refreshes, but we can also assign to it directly to show the
	// reorder immediately while the PATCH is in flight. The next data
	// invalidation re-projects and either confirms the optimistic state or
	// (on error rollback) restores the prior order.
	let localOrder: { A: SlotStanding[]; B: SlotStanding[] } = $derived({
		A: [...slotsA],
		B: [...slotsB],
	});

	let dragSlotId = $state<string | null>(null);
	let dragOver = $state<{ division: Division; index: number } | null>(null);

	// Which division the currently-dragged slot lives in. Same-div drops
	// "auto-append" on the last row thanks to the source-removal index shift,
	// so we only need the explicit end-zone for cross-division drags — using
	// this to gate the strip's visibility avoids a useless dashed bar when
	// the source is already in this division.
	const dragSourceDivision = $derived.by((): Division | null => {
		if (!dragSlotId) return null;
		for (const d of ["A", "B"] as const) {
			if (localOrder[d].some((s) => s.slot_id === dragSlotId)) return d;
		}
		return null;
	});

	function onSlotDragStart(slotId: string, e: DragEvent) {
		if (!isAdmin || busy || data.tournament.status !== "setup") {
			e.preventDefault();
			return;
		}
		dragSlotId = slotId;
		if (e.dataTransfer) {
			e.dataTransfer.effectAllowed = "move";
			e.dataTransfer.setData("text/plain", slotId);
		}
	}

	// "Drop on row N" = "this slot takes row N's seat; row N and everything
	// after shift down". Cleaner and more reachable than bisect-by-Y, which
	// leaves the bottom-half target a 10px sliver on small rows and makes
	// the last-row's "drop below" impossible to hit. End-zone handles the
	// "append after the last row" case explicitly.
	function onSlotDragOverRow(division: Division, idx: number, e: DragEvent) {
		if (!dragSlotId) return;
		e.preventDefault();
		if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
		dragOver = { division, index: idx };
	}

	function onSlotDragOverEnd(division: Division, e: DragEvent) {
		if (!dragSlotId) return;
		e.preventDefault();
		if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
		dragOver = { division, index: localOrder[division].length };
	}

	function onSlotDragOverEmpty(division: Division, e: DragEvent) {
		if (!dragSlotId) return;
		e.preventDefault();
		if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
		dragOver = { division, index: 0 };
	}

	function onSlotDragEnd() {
		dragSlotId = null;
		dragOver = null;
	}

	async function onSlotDrop(division: Division, e: DragEvent) {
		e.preventDefault();
		if (!dragSlotId || !dragOver) {
			onSlotDragEnd();
			return;
		}
		const slotId = dragSlotId;
		const insertAt = dragOver.index;
		onSlotDragEnd();

		// Pluck the slot from whichever division currently holds it so we can
		// re-insert it at the drop target's index.
		const next: { A: SlotStanding[]; B: SlotStanding[] } = {
			A: [...localOrder.A],
			B: [...localOrder.B],
		};
		let fromDiv: Division | null = null;
		let moved: SlotStanding | undefined;
		for (const d of ["A", "B"] as const) {
			const i = next[d].findIndex((s) => s.slot_id === slotId);
			if (i >= 0) {
				fromDiv = d;
				[moved] = next[d].splice(i, 1);
				break;
			}
		}
		if (!moved || !fromDiv) return;

		// "Take row N's seat" semantics: insert at insertAt directly. Splice
		// clamps insertAt > array.length to "append" automatically, so the
		// end-zone (insertAt = slots.length) works without a special case.
		next[division].splice(insertAt, 0, moved);

		// No-op when the resulting array matches the starting one (e.g.,
		// dropped onto own row, or end-zone with source already at end of
		// same division).
		if (
			fromDiv === division &&
			next[division].length === localOrder[division].length &&
			next[division].every(
				(s, i) => s.slot_id === localOrder[division][i].slot_id,
			)
		) {
			return;
		}

		localOrder = next;
		const divisions = {
			A: next.A.map((s) => s.slot_id),
			B: next.B.map((s) => s.slot_id),
		};
		const result = await withBusy(
			() => cloudApi.reorderSlots(data.tournament.tournament_id, divisions),
			"Reordered slots",
		);
		if (result === null) {
			// Roll back optimistic UI on failure — invalidateAll didn't run, so
			// the resync $effect won't fire on its own.
			localOrder = { A: [...slotsA], B: [...slotsB] };
		}
	}

	async function startTournament() {
		if (
			!(await confirmDialog({
				title: "Start tournament",
				message:
					"Start the tournament? Locks the slot list and generates Round 1 for both divisions.",
				confirmLabel: "Start",
			}))
		)
			return;
		await withBusy(
			() => cloudApi.startTournament(data.tournament.tournament_id),
			"Started tournament",
		);
	}

	async function transitionChampionship(overrideRanks?: string[]) {
		await withBusy(
			() =>
				cloudApi.transitionChampionship(
					data.tournament.tournament_id,
					overrideRanks ? { override_ranks: overrideRanks } : {},
				),
			"Transitioned to championship",
		);
	}
</script>

<!-- TournamentSkeleton (./TournamentSkeleton.svelte) draws the cards below the
     header card while a navigation into a tournament is pending. Update it when
     their layout changes. The header card has its own comment in
     TournamentHeader.svelte. -->
<TournamentHeader
	tournament={data.tournament}
	{statusMeta}
	{hero}
	{playerCount}
	{user}
	combined={data.standings.combined_qualifier_ranking ?? null}
	{isAdmin}
	{canSignUp}
	{busy}
	{startReady}
	{transitionReady}
	onStart={startTournament}
	onConfirmTransition={transitionChampionship}
/>

<!-- Your own next match, directly under the header's progress bar: the reason
most players open the page, and the only place an unscheduled match of theirs
is visible at all (every other view partitions by scheduled time). Hides itself
for anonymous viewers, non-participants, and once you're out. -->
<TournamentNextMatchPanel
	tournament={data.tournament}
	matches={data.matches}
	{placeholders}
	zone={clock.zone}
	{slotLabels}
	{slotUserIds}
	{slotSlugs}
	{slotAvatars}
	{slotSchedulingZones}
	{user}
	{isAdmin}
	onSubstitute={isAdmin ? substituteSlot : undefined}
/>

<!-- Live & upcoming matches, surfaced on the overview page while the
tournament is running — the most-used view mid-tournament. Hidden in
setup (no matches) and complete (bracket/standings tell that story). -->
{#if showLiveMatches}
	<TournamentUpNextPanel
		tournament={data.tournament}
		matches={data.matches}
		zone={clock.zone}
		{slotLabels}
		{slotUserIds}
		{slotSlugs}
		{slotAvatars}
		{slotSchedulingZones}
		{user}
		{isAdmin}
		onSubstitute={isAdmin ? substituteSlot : undefined}
	/>
{/if}

{#if data.tournament.status === "setup"}
	{#if isAdmin}
		<!-- Left column stacks Overview + Signups; Maps sits in the right
		column at its natural height (items-start), so there's blank space
		to the right of Signups until the maps panel grows as maps are added. -->
		<div class="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
			<div>
				<TournamentOverviewPanel tournament={data.tournament} />
				<TournamentConfigurationPanel
					tournament={data.tournament}
					divACount={slotsA.length}
					divBCount={slotsB.length}
				/>
			</div>
			<TournamentMapsPanel tournament={data.tournament} />
		</div>
	{/if}

	<section
		class="mb-6 rounded-lg p-4"
		style="background-color: rgb(var(--color-surface));"
	>
		<h2 class="mb-3 text-sm font-bold text-tan">Slots</h2>

		{#if isAdmin}
			<div
				class="mb-3 flex flex-wrap items-end gap-2 rounded-lg p-3"
				style="background-color: rgb(var(--color-surface-raised));"
			>
				<label class="block min-w-[14rem] text-xs text-tan">
					Player
					<div class="mt-1">
						<UserAutocomplete
							value={newSlotUsername}
							onValueChange={(v) => (newSlotUsername = v)}
							onSelectUser={(u) => (newSlotUserId = u?.user_id ?? null)}
							disabled={busy}
							inputClass="bg-surface focus:outline-none"
							onEnter={() => {
								if (!busy && newSlotUsername.trim()) addSlot();
							}}
							inputAttrs={{
								"data-1p-ignore": "true",
								"data-lpignore": "true",
								"data-bwignore": "true",
								"data-form-type": "other",
							}}
						/>
					</div>
				</label>
				<div class="text-xs text-tan">
					<span class="block">Division</span>
					<RadioGroup
						value={newSlotDivision}
						onChange={(v) => (newSlotDivision = v as Division)}
						ariaLabel="Division"
						class="mt-1 flex gap-3"
					>
						<label class="flex cursor-pointer items-center gap-1">
							<RadioItem value="A" />
							{data.tournament.division_a_name}
						</label>
						<label class="flex cursor-pointer items-center gap-1">
							<RadioItem value="B" />
							{data.tournament.division_b_name}
						</label>
					</RadioGroup>
				</div>
				<button
					type="button"
					class="rounded border border-tan px-3 py-1.5 text-xs text-tan disabled:opacity-50"
					onclick={addSlot}
					disabled={busy || !newSlotUsername.trim()}
				>
					Add slot
				</button>
			</div>
		{:else if !hasAnyStandings}
			<p class="mb-3 text-xs text-tan opacity-70">
				{#if data.tournament.signups_open}
					Players will appear here as they sign up.
				{:else}
					The tournament hasn't started yet. Players will appear here as they're
					added.
				{/if}
			</p>
		{/if}

		<div class="grid grid-cols-1 gap-3 lg:grid-cols-2">
			{#each ["A", "B"] as const as div (div)}
				{@const slots = localOrder[div]}
				{@const draggable = isAdmin && !busy}
				<div
					class="rounded-lg p-3"
					style="background-color: rgb(var(--color-surface-raised));"
				>
					<h3 class="mb-2 text-xs uppercase text-tan opacity-70">
						{data.standings.divisions[div].name}
					</h3>
					{#if slots.length === 0}
						<p
							class="text-xs text-tan opacity-50"
							class:outline={isAdmin &&
								dragSlotId &&
								dragOver?.division === div}
							class:outline-orange={isAdmin &&
								dragSlotId &&
								dragOver?.division === div}
							ondragover={(e) => onSlotDragOverEmpty(div, e)}
							ondrop={(e) => onSlotDrop(div, e)}
							role="presentation"
						>
							No slots yet.
						</p>
					{:else}
						<table class="w-full text-xs text-tan">
							<thead>
								<tr class="border-b border-black">
									{#if isAdmin}
										<th class="w-4"></th>
									{/if}
									<th class="py-1 pr-2 text-left">#</th>
									<th class="py-1 pr-2 text-left">Player</th>
									{#if isAdmin}
										<th
											class="py-1 pr-2 text-right"
											title="Timezone the scheduling DM will print — the player's account zone when they have set one, else the seat's own"
											>Zone</th
										>
									{/if}
									<th class="py-1 text-right">Claimed</th>
									{#if isAdmin}
										<th class="py-1 pl-2 text-right"></th>
									{/if}
								</tr>
							</thead>
							<tbody>
								{#each slots as s, idx (s.slot_id)}
									{@const showRowTarget =
										dragSlotId !== null &&
										dragSlotId !== s.slot_id &&
										dragOver?.division === div &&
										dragOver.index === idx}
									<tr
										class="border-b border-black border-opacity-30 last:border-0"
										class:opacity-40={dragSlotId === s.slot_id}
										class:bg-orange={showRowTarget}
										class:bg-opacity-20={showRowTarget}
										draggable={draggable ? "true" : "false"}
										ondragstart={(e) => onSlotDragStart(s.slot_id, e)}
										ondragend={onSlotDragEnd}
										ondragover={(e) => onSlotDragOverRow(div, idx, e)}
										ondrop={(e) => onSlotDrop(div, e)}
									>
										{#if isAdmin}
											<td
												class="select-none py-1 pr-1 text-center text-tan opacity-40"
												class:cursor-grab={draggable}
												aria-label="Drag to reorder"
											>
												⋮⋮
											</td>
										{/if}
										<td class="py-1 pr-2 font-mono">
											{s.swiss_seed ?? s.rank}
										</td>
										<td class="py-1 pr-2">
											<!-- Name links to the claiming player; the "Claimed" ✓
											     column beside it is literally this same user_id.
											     Avatar stays unlinked for the reason SwissStandings
											     documents (the admin row's name lives inside the
											     substitute editor). -->
											<span class="flex items-start gap-1">
												<PlayerAvatar avatarUrl={s.avatar_url} size={15} />
												{#if isAdmin}
													<SlotUsernameCell
														slotId={s.slot_id}
														userId={s.user_id}
														slug={s.slug}
														username={s.display_name}
														handle={s.discord_username}
														answer={s.signup_answer}
														editAnswer
														disabled={busy}
														onSubstitute={(u, userId, answer) =>
															substituteSlot(s.slot_id, u, userId, answer)}
													/>
												{:else}
													<ProfileLink
														userId={s.user_id}
														slug={s.slug}
														class="hover:underline {COARSE_TAP_TARGET}"
													>
														<span>
															{s.display_name ??
																`slot ${s.slot_id.slice(0, 6)}`}
														</span>
													</ProfileLink>
												{/if}
											</span>
										</td>
										{#if isAdmin}
											<td class="py-1 pr-2 text-right">
												<SlotTimezoneCell
													resolved={s.timezone}
													seatZone={s.slot_timezone}
													disabled={busy}
													onSave={(zone) => setSlotTimezone(s.slot_id, zone)}
												/>
											</td>
										{/if}
										<td class="py-1 text-right">
											{s.user_id ? "✓" : "—"}
										</td>
										{#if isAdmin}
											<td class="py-1 pl-2 text-right">
												<button
													type="button"
													class="text-xs text-tan opacity-50 hover:text-red-400 hover:opacity-100 disabled:opacity-20"
													onclick={() => deleteSlot(s.slot_id)}
													disabled={busy}
													aria-label="Delete slot"
												>
													×
												</button>
											</td>
										{/if}
									</tr>
								{/each}
							</tbody>
						</table>
						{#if isAdmin && dragSlotId && dragSourceDivision !== div}
							{@const showEndTarget =
								dragOver?.division === div && dragOver.index === slots.length}
							<div
								class="mt-1 rounded border border-dashed py-2"
								class:border-orange={showEndTarget}
								class:bg-orange={showEndTarget}
								class:bg-opacity-20={showEndTarget}
								class:border-black={!showEndTarget}
								class:opacity-60={!showEndTarget}
								ondragover={(e) => onSlotDragOverEnd(div, e)}
								ondrop={(e) => onSlotDrop(div, e)}
								role="presentation"
							></div>
						{/if}
					{/if}
				</div>
			{/each}
		</div>
	</section>
{:else if !hasAnyStandings}
	<section
		class="mb-6 rounded-lg p-6 text-center"
		style="background-color: rgb(var(--color-surface));"
	>
		<p class="text-sm text-tan opacity-70">No standings available yet.</p>
	</section>
{:else if phone}
	<div class="mb-3">
		<SegmentedSwitch
			items={phoneSections}
			value={phoneSection}
			onChange={(key) => (phoneSection = key)}
			ariaLabel="Bracket"
			itemClass="!whitespace-normal"
		/>
	</div>
	{#if phoneSection === "championship"}
		{@render championshipCard()}
	{:else}
		{@render divisionCard(phoneSection)}
	{/if}
{:else}
	{#if data.bracket.rounds.length > 0}
		{@render championshipCard()}
	{/if}
	{#each ["A", "B"] as const as division (division)}
		{@render divisionCard(division)}
	{/each}
{/if}

{#snippet championshipCard()}
	<!-- Bracket diagram and standings share one card and are
	     toggled (not stacked), matching the Swiss divisions.
	     MAX_BRACKET_W (ChampionshipBracketTree.svelte) subtracts this
	     card's p-4 from the full track's width. Change it with the
	     padding.
	     The vignette darkens the panel from its surface at the centre to
	     surface-deep at the edges, behind both views. It is the
	     championship's alone: the Swiss division panels keep a flat fill. -->
	<Tabs.Root
		bind:value={championshipView}
		class="mb-3 rounded-lg p-4 pb-2"
		style="background-color: rgb(var(--color-surface)); background-image: radial-gradient(ellipse at center, rgb(var(--color-surface)) 40%, rgb(var(--color-surface-deep)) 100%);"
	>
		<div
			class="mb-3 flex items-center justify-between gap-3 rounded-lg px-3 py-2"
			style="background-color: rgb(var(--color-surface-raised));"
		>
			<h2 class="text-lg font-bold text-tan">Championship</h2>
			<Tabs.List
				class="relative grid shrink-0 grid-cols-2 overflow-hidden rounded-lg border-2 border-surface"
				style="background-color: rgb(var(--color-surface));"
			>
				<div
					class="pointer-events-none absolute inset-y-0 left-0 w-1/2 transition-transform duration-200 ease-out"
					style:background-color="rgb(var(--color-surface-raised))"
					style:transform={championshipView === "standings"
						? "translateX(100%)"
						: "translateX(0)"}
				></div>
				<Tabs.Trigger value="diagram" class={viewTriggerClass}>
					Bracket
				</Tabs.Trigger>
				<Tabs.Trigger value="standings" class={viewTriggerClass}>
					Standings
				</Tabs.Trigger>
			</Tabs.List>
		</div>
		<div class="view-stack">
			{#key championshipView}
				<div
					class="view-pane"
					in:fade={{ duration: 200 }}
					out:fade={{ duration: 200 }}
				>
					{#if championshipView === "standings"}
						<ChampionshipStandings
							bracket={data.bracket}
							isComplete={data.tournament.status === "complete"}
						/>
					{:else}
						<div class="mb-3">
							<PickPreferenceNote />
						</div>
						{#if phone}
							<ChampionshipRoundList
								bracket={data.bracket}
								tournamentSlug={data.tournament.slug}
								mapPool={data.tournament.map_pool}
								onMatchClick={openMatch}
							/>
						{:else}
							<ChampionshipBracketTree
								bracket={data.bracket}
								tournamentSlug={data.tournament.slug}
								mapPool={data.tournament.map_pool}
								onMatchClick={openMatch}
							/>
						{/if}
					{/if}
				</div>
			{/key}
		</div>
	</Tabs.Root>
{/snippet}

{#snippet divisionCard(division: Division)}
	{@const divisionData = data.standings.divisions[division]}
	{#if divisionData.standings.length > 0}
		<!-- Bracket diagram and standings share one card and are
		     toggled (not stacked) to keep the page compact. -->
		<Tabs.Root
			bind:value={swissView[division]}
			class="mb-3 rounded-lg p-4"
			style="background-color: rgb(var(--color-surface));"
		>
			<div
				class="mb-3 flex items-center justify-between gap-3 rounded-lg px-3 py-2"
				style="background-color: rgb(var(--color-surface-raised));"
			>
				<h2 class="text-lg font-bold text-tan">
					{divisionData.name}
				</h2>
				<Tabs.List
					class="relative grid shrink-0 grid-cols-2 overflow-hidden rounded-lg border-2 border-surface"
					style="background-color: rgb(var(--color-surface));"
				>
					<div
						class="pointer-events-none absolute inset-y-0 left-0 w-1/2 transition-transform duration-200 ease-out"
						style:background-color="rgb(var(--color-surface-raised))"
						style:transform={swissView[division] === "standings"
							? "translateX(100%)"
							: "translateX(0)"}
					></div>
					<Tabs.Trigger value="diagram" class={viewTriggerClass}>
						Rounds
					</Tabs.Trigger>
					<Tabs.Trigger value="standings" class={viewTriggerClass}>
						Standings
					</Tabs.Trigger>
				</Tabs.List>
			</div>
			<div class="view-stack">
				{#key swissView[division]}
					<div
						class="view-pane"
						in:fade={{ duration: 200 }}
						out:fade={{ duration: 200 }}
					>
						{#if swissView[division] === "standings"}
							<SwissStandings
								divisionName=""
								standings={divisionData.standings}
								isViewerAdmin={isAdmin}
								{busy}
								onSubstitute={data.tournament.status === "championship"
									? undefined
									: substituteSlot}
								onSetTimezone={isAdmin ? setSlotTimezone : undefined}
								onWithdraw={data.tournament.status === "swiss"
									? withdrawSlot
									: undefined}
								onReinstate={data.tournament.status === "swiss"
									? reinstateSlot
									: undefined}
								onSwap={data.tournament.status === "swiss"
									? swapSlots
									: undefined}
								opponentBySlot={swissOpponentBySlot}
								onAddMatch={openRoundByDivision[division].roundId
									? (slotId, otherSlotId) =>
											addMatch(division, slotId, otherSlotId)
									: undefined}
								unpairedInOpenRound={openRoundByDivision[division].unpaired}
							/>
						{:else}
							<div class="mb-3">
								<PickPreferenceNote />
							</div>
							{#if phone}
								<SwissRoundList
									winsToAdvance={data.tournament.swiss_wins_to_advance}
									lossesToEliminate={data.tournament.swiss_losses_to_eliminate}
									standings={divisionData.standings}
									matches={matchesByDivision[division]}
									tournamentSlug={data.tournament.slug}
									mapPool={data.tournament.map_pool}
									onMatchClick={openMatch}
								/>
							{:else}
								<SwissFlowBracket
									winsToAdvance={data.tournament.swiss_wins_to_advance}
									lossesToEliminate={data.tournament.swiss_losses_to_eliminate}
									maxRounds={data.tournament.swiss_max_rounds}
									standings={divisionData.standings}
									matches={matchesByDivision[division]}
									tournamentSlug={data.tournament.slug}
									mapPool={data.tournament.map_pool}
									onMatchClick={openMatch}
								/>
							{/if}
						{/if}
					</div>
				{/key}
			</div>
		</Tabs.Root>
	{/if}
{/snippet}

<!-- Match detail. Page-level (its data bundle is assembled here and both
     brackets link to it) and anchored to the bracket cell carrying the open
     match's id; open is driven by the `?match=` shallow-routing deep link. -->
<Popover
	open={openMatchId !== null}
	onOpenChange={(o) => {
		if (!o) closeMatch();
	}}
	customAnchor={openMatchId ? `[data-match-id="${openMatchId}"]` : null}
	side={matchSide}
	align="center"
	contentClass="w-[min(92vw,35.2rem)]"
	frameClass="bg-surface p-3 shadow-[0_24px_64px_-12px_rgb(var(--color-black)/0.85)]"
	ariaLabel="Match detail"
>
	{#if currentMatch}
		{#key currentMatch.match_id}
			<MatchPopover
				match={currentMatch}
				tournament={data.tournament}
				{slotLabels}
				{slotUserIds}
				{slotSlugs}
				{slotAvatars}
				{user}
				{slotSchedulingZones}
				onSubstitute={isAdmin ? substituteSlot : undefined}
				onClose={closeMatch}
			/>
		{/key}
	{/if}
</Popover>

<style>
	/* Crossfade the two views: both panes occupy the same grid cell so the
	   outgoing (out:fade) and incoming (in:fade) overlap in place — no transform,
	   so nothing inside a pane shifts. The cell tracks the taller pane only while
	   both are mounted, then settles to the active one. minmax(0,1fr) keeps the
	   column at the available width so the bracket scrolls internally rather than
	   widening the card. */
	.view-stack {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
	}

	.view-stack > :global(.view-pane) {
		grid-area: 1 / 1;
		min-width: 0;
	}
</style>
