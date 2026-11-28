<script lang="ts">
	// Match detail body, rendered inside a page-level Popover (see the
	// tournaments/[slug] page). The popover is anchored to the bracket cell the
	// match belongs to via customAnchor, and its open state is driven by the
	// shallow-routing `?match=` deep link — so this component is pure content
	// (no overlay / escape / positioning of its own).
	import { resolve } from "$app/paths";
	import {
		cloudApi,
		type TournamentDetail,
		type TournamentMatch,
		type UserMe,
		type UserSearchResult,
	} from "$lib/api-cloud";
	import type { ChartOption } from "$lib/echarts";
	import type { FullGameData } from "$lib/parser/types";
	import { PUBLIC_ORIGIN } from "$lib/page-meta";
	import Chart from "$lib/Chart.svelte";
	import SpriteIcon from "$lib/game-detail/SpriteIcon.svelte";
	import { victoryPointsByPlayer } from "$lib/game-detail/victory-points";
	import ProfileLink from "$lib/ProfileLink.svelte";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";
	import { padMatchNumber } from "$lib/tournament/match-numbers";
	import { matchBracketLabel } from "$lib/tournament/bracket-label";
	import CopyButton from "$lib/tournament/CopyButton.svelte";
	import CopyMark from "$lib/ui/CopyMark.svelte";
	import CheckMark from "$lib/ui/CheckMark.svelte";
	import UserAutocomplete from "$lib/ui/UserAutocomplete.svelte";
	import SchedulePopover from "$lib/tournament/SchedulePopover.svelte";
	import { SPRITE_MANIFEST } from "$lib/generated/sprite-manifest";
	import { clockFaceIs12Hour } from "$lib/stores/clock-face.svelte";
	import {
		CHART_THEME,
		getChartColor,
		getCivilizationColor,
		tooltipComparison,
		tooltipRow,
	} from "$lib/config";
	import {
		archetypeSpriteKey,
		formatArchetype,
		formatEnum,
		formatRelativeToNow,
		formatScheduledWithLocal,
		formatInteger,
		nationName,
		turnLabel,
	} from "$lib/utils/formatting";
	import { withEndStateTotal } from "$lib/utils/victory-point-series";
	import {
		isMatchParticipant,
		matchSlotArchetype,
		matchSlotAvatarUrl,
		matchSlotNation,
		matchSlotDisplayName,
		matchSlotOutcome,
		matchSlotSlug,
		matchSlotUserId,
	} from "$lib/tournament/match-occupant";
	import {
		CAST_GRACE_MS,
		partPlayed,
		upcomingScheduledParts,
	} from "$lib/tournament/parts";
	import { seshMatchLine, seshVersus } from "$lib/tournament/sesh";
	import { mapScriptLabel } from "$lib/tournament/map-scripts";
	import {
		atlasMapUrl,
		distinguishingOptions,
		mapCaveatNote,
		mapInAtlas,
		mapPoolLabel,
		poolEntryById,
	} from "$lib/tournament/map-script-options";
	import Select from "$lib/ui/Select.svelte";
	import { runAction } from "$lib/tournament/async-action";
	import FormFooter from "$lib/tournament/FormFooter.svelte";
	import type { SelectOption } from "$lib/ui/types";

	const MAP_ICON = SPRITE_MANIFEST["icons/MAP_OVERVIEW"];

	interface Props {
		match: TournamentMatch;
		tournament: TournamentDetail;
		slotLabels: Record<string, string>;
		slotUserIds: Record<string, string | null>;
		// Live slot → profile slug, resolved alongside slotUserIds so a
		// link's two halves always describe the same person (see matchSlotSlug).
		slotSlugs: Record<string, string | null>;
		slotAvatars: Record<string, string | null>;
		// Each slot occupant's timezone for the "Copy DM" scheduling template,
		// resolved by schedulingZone ($lib/tournament/slot-identity). Admin-only,
		// and null per slot when nothing is known. Required rather than optional:
		// the DM is reachable from four surfaces, and the three that didn't pass
		// the optional predecessor printed "(timezone TBD)" for everyone.
		slotSchedulingZones: Record<string, string | null>;
		user: UserMe | null;
		// Admin substitute: rename the named slot's occupant, optionally pre-
		// linking to a registered user (userId from the autocomplete; null for
		// free text). Wired by the parent to the same handler that drives the
		// swiss-standings edit pencil; undefined for non-admin viewers.
		onSubstitute?: (
			// eslint-disable-next-line no-unused-vars -- param names are documentary
			slotId: string,
			// eslint-disable-next-line no-unused-vars -- param names are documentary
			newUsername: string,
			// eslint-disable-next-line no-unused-vars -- param names are documentary
			userId: string | null,
		) => void;
		onClose: () => void;
	}

	let {
		match,
		tournament,
		slotLabels,
		slotUserIds,
		slotSlugs,
		slotAvatars,
		slotSchedulingZones,
		user,
		onSubstitute,
		onClose,
	}: Props = $props();

	// The viewer's clock face. This card always renders both clocks ("14:30 UTC
	// (7:30 AM PDT)"), so it follows the preference whichever way the page's
	// UTC/local toggle is set — only the parenthetical local half is affected.
	const use12Hour = $derived(clockFaceIs12Hour());

	type EditMode = "none" | "map" | "retro";
	let editMode = $state<EditMode>("none");
	let busy = $state(false);

	// Inline substitute editor (admin-only). When a side is set, the matching
	// slot's name in the header is replaced by an input + ✓ / × buttons.
	// Defined here so the binding exists in the script's lexical scope; the
	// derived gate / save handler live below the labels they read.
	let substituteSide = $state<"a" | "b" | null>(null);
	let substituteValue = $state("");
	// Set when the admin picks a user from the autocomplete; null for a free-
	// text substitution. Cleared on open/cancel and when the value diverges
	// from the picked handle.
	let substitutePickedUserId = $state<string | null>(null);
	let substituteError = $state<string | null>(null);

	// Edit-form state lives at module scope so it survives data refreshes
	// (e.g. an invalidateAll from a sibling save) without clobbering whatever
	// the admin is currently typing. The parent is expected to wrap the popover
	// in {#key match.match_id} so navigating to a different match remounts
	// and resets these naturally.
	// svelte-ignore state_referenced_locally
	let mapPoolIdInput = $state(match.map_pool_id ?? "");
	// svelte-ignore state_referenced_locally
	let retroWinnerSlotId = $state<string | null>(match.winner_slot_id);
	// svelte-ignore state_referenced_locally
	let retroStatus = $state<"complete" | "forfeit" | "pending">(
		match.status === "complete" || match.status === "forfeit"
			? match.status
			: "complete",
	);

	const isAdmin = $derived(tournament.is_viewer_admin === true);
	// Synthesized client-side placeholder for a future championship cell that
	// the backend hasn't generated yet. Triggers preview-mode rendering:
	// "TBD" for unresolved feeder sides, no map / no upload / no retro
	// actions, substitute pencil only on resolved sides.
	const isPlaceholder = $derived(match.is_placeholder === true);
	// `slot_a_id` is non-empty string for real matches; the placeholder
	// synthesizer falls back to "" when the feeder hasn't decided.
	const isSlotAResolved = $derived(match.slot_a_id !== "");
	// Labels and avatars prefer the per-match snapshot for non-pending matches
	// (so a later substitution doesn't rewrite historical names/avatars), and
	// fall through to the live slotLabels/slotAvatars maps for pending matches.
	const slotALabel = $derived(
		isPlaceholder && !isSlotAResolved
			? "TBD"
			: (matchSlotDisplayName(match, "a", slotLabels) ?? "—"),
	);
	const slotBLabel = $derived(
		match.slot_b_id !== null
			? (matchSlotDisplayName(match, "b", slotLabels) ?? "—")
			: isPlaceholder
				? "TBD"
				: "Bye",
	);
	// The substitute editor seeds/compares against the LIVE slot's raw handle
	// (admin-only field), never the display label — so opening it on a claimed
	// slot can't rewrite the handle to the display name and unlink the slot.
	// Falls back to the label when the handle is absent (non-admins can't
	// substitute anyway; unclaimed slots have handle == typed name == label).
	const slotAHandle = $derived(match.slot_a_discord_username ?? slotALabel);
	const slotBHandle = $derived(match.slot_b_discord_username ?? slotBLabel);

	// Copy-paste of the Discord thread title — "Match N - Player1 v Player2" —
	// using each side's display name. Only offered when the parent supplied a
	// (global) match number.
	const threadTitle = $derived(
		match.match_number != null
			? `Match ${padMatchNumber(match.match_number)} - ${slotALabel} v ${slotBLabel}`
			: null,
	);

	// Admin "easy DM" — a ready-to-paste Discord message pairing the two players
	// for their round: match number, map (name + atlas deep link), scheduling
	// instructions with a deep link to this match's card, DLC/host instructions,
	// each player's timezone (from their signup answer), and the caster-thread
	// nudge. Only for a real, two-player match with a number; timezones fall back
	// to a placeholder when the answer is missing.
	const dmText = $derived.by(() => {
		const num = match.match_number;
		if (num == null || isPlaceholder || match.slot_b_id == null) {
			return null;
		}
		const round = match.round_number ?? "?";
		const caveat = matchEntry ? mapCaveatNote(matchEntry) : "";
		const caveatSuffix = caveat ? `\n${caveat}` : "";
		let mapLine: string;
		if (!mapName) {
			mapLine = "Your map is **TBD**";
		} else if (matchEntry && mapInAtlas(matchEntry)) {
			// Link the map name straight to its atlas page (Discord masked link).
			mapLine = `Your map is [**${mapName}**](${atlasMapUrl(matchEntry)})${caveatSuffix}`;
		} else {
			// Not on the atlas — show the name plain, no dead link.
			mapLine = `Your map is **${mapName}**${caveatSuffix}`;
		}
		const tzA = slotSchedulingZones[match.slot_a_id] ?? "(timezone TBD)";
		const tzB = slotSchedulingZones[match.slot_b_id] ?? "(timezone TBD)";
		// Caster-thread link, resolved from the tournament's admin-curated Links
		// (first label containing "cast", e.g. "Caster thread") rather than a
		// hardcoded channel — each tournament points at its own thread. The
		// caster paragraph appears whenever the link is configured.
		const casterLink = tournament.links.find((l) => /cast/i.test(l.label))?.url;
		return [
			`Match ${padMatchNumber(num)} - ${slotALabel} v ${slotBLabel}`,
			"",
			`Hello! You're matched in Round ${round} of ${tournament.name}.`,
			"",
			mapLine,
			"",
			"Please work together to schedule a time for your match",
			"",
			// Deep link straight to this match's card, where either player can set
			// the time themselves — the DM is where they're being asked to schedule,
			// so it's where the affordance has to be reachable from.
			`Either of you can set the time here: ${PUBLIC_ORIGIN}/tournaments/${tournament.slug}?match=${match.match_id}`,
			"",
			"(Also please confirm at least one of you has all the DLC and thus can host; if both of you have all the DLC, the second listed player can host if they prefer)",
			"",
			`${slotALabel} is ${tzA}`,
			`and ${slotBLabel} is ${tzB}`,
			...(casterLink
				? [
						"",
						"Once you confirm a time, please post in the caster thread to help find a caster!",
						"",
						casterLink,
						"",
						"We want to cast as many matches as we can!",
					]
				: []),
		].join("\n");
	});

	// "Just scheduled — appreciate a caster!" post for the casters channel: this
	// match's still-upcoming scheduled sittings, each as a sesh line, with a
	// caster nudge when any of them still needs one. Open to any viewer (a
	// player announcing their own match, or a TO) — it's all public info, and
	// player mentions fall back to display names when discord_id isn't exposed
	// (admin-only). Null (button hidden) when nothing's scheduled ahead —
	// there's nothing to announce or cast.
	const casterPostText = $derived.by(() => {
		const parts = upcomingScheduledParts([match]);
		if (parts.length === 0) return null;
		const versus = seshVersus(match, slotLabels);
		const lines = parts.map(({ part, partNumber, split }) =>
			seshMatchLine({
				matchNumber: match.match_number,
				versus,
				partNumber,
				split,
				scheduledAt: part.scheduled_at,
			}),
		);
		const needsCaster = parts.some(({ part }) => part.casters.length === 0);
		return [
			"Just scheduled:",
			...lines,
			...(needsCaster ? ["Appreciate a caster!"] : []),
		].join("\n");
	});

	const winnerSide = $derived<"a" | "b" | null>(
		matchSlotOutcome(match, "a") === "won"
			? "a"
			: matchSlotOutcome(match, "b") === "won"
				? "b"
				: null,
	);
	const loserSide = $derived<"a" | "b" | null>(
		winnerSide === null ? null : winnerSide === "a" ? "b" : "a",
	);
	const winnerLabel = $derived(
		winnerSide === null
			? null
			: (matchSlotDisplayName(match, winnerSide, slotLabels) ?? null),
	);
	// The slot that didn't win — used for the dimmed half of the title.
	const loserLabel = $derived.by(() => {
		if (loserSide === null) return null;
		const loserId = loserSide === "a" ? match.slot_a_id : match.slot_b_id;
		if (loserId === null) return "Bye";
		return matchSlotDisplayName(match, loserSide, slotLabels) ?? "—";
	});

	const slotAAvatar = $derived(matchSlotAvatarUrl(match, "a", slotAvatars));
	const slotBAvatar = $derived(
		match.slot_b_id !== null
			? matchSlotAvatarUrl(match, "b", slotAvatars)
			: null,
	);
	// Both resolve off the sides above rather than re-deriving the outcome.
	// matchSlotAvatarUrl already yields null for a side with no slot (a bye's
	// empty half), so the loser needs no extra guard.
	const winnerAvatar = $derived(
		winnerSide !== null
			? matchSlotAvatarUrl(match, winnerSide, slotAvatars)
			: null,
	);
	const loserAvatar = $derived(
		loserSide !== null
			? matchSlotAvatarUrl(match, loserSide, slotAvatars)
			: null,
	);
	// Profile behind the winner, for the two winner cards below (the header
	// matchup resolves its own per side inside nameWithEdit). Same snapshot-first
	// rule as the label it sits next to, so name and destination agree.
	const winnerUserId = $derived(
		winnerSide !== null
			? matchSlotUserId(match, winnerSide, slotUserIds)
			: null,
	);
	// Resolved from the same side under the same rule, so the winner cards'
	// link points at the account winnerUserId names.
	const winnerSlug = $derived(
		winnerSide !== null ? matchSlotSlug(match, winnerSide, slotSlugs) : null,
	);

	// The map_pool instance this match was assigned, resolved from its id.
	const matchEntry = $derived(
		poolEntryById(tournament.map_pool, match.map_pool_id),
	);
	// Options that vary across the pool — drives the variant shown in map labels.
	const distinguishing = $derived(distinguishingOptions(tournament.map_pool));
	// Full map label ("Square Duel Coastal Rain Basin PS"), falling back to the
	// bare script label if the instance is no longer in the pool.
	const mapName = $derived(
		match.map_script
			? matchEntry
				? mapPoolLabel(matchEntry, distinguishing, false)
				: mapScriptLabel(match.map_script)
			: null,
	);

	const isParticipant = $derived(isMatchParticipant(match, slotUserIds, user));
	// Placeholder cells don't correspond to a real tournament_matches row
	// yet, so any action that PATCHes the match (map, retro, upload-link) is
	// suppressed in preview mode.
	// Participant uploads their own match. Non-admins only while pending
	// (first-upload-wins, no replace). Admin participants any time — that's
	// how an admin fixes a wrong save on their own already-reported match,
	// using the participant "which nation were you?" picker.
	const canUploadAsParticipant = $derived(
		!isPlaceholder &&
			isParticipant &&
			match.status !== "bye" &&
			(match.status === "pending" || isAdmin),
	);
	// Observer (admin acting on someone else's match) — only when NOT a
	// participant, so an admin-participant never lands in the dual-slot
	// observer picker for their own game.
	const canUploadAsObserver = $derived(
		!isPlaceholder && isAdmin && !isParticipant && match.status !== "bye",
	);
	const canEditMap = $derived(
		!isPlaceholder && isAdmin && match.status === "pending",
	);
	const canRetroEdit = $derived(
		!isPlaceholder && isAdmin && match.status !== "bye",
	);
	const retroEditLabel = $derived(
		match.status === "pending" ? "Set result" : "Edit result",
	);
	// Scheduling/streams (time / casters / stream links) on any real, non-bye
	// match. An admin gets it in every status: pending to coordinate the upcoming
	// game, complete/forfeit to attach stream links and casters after it's played.
	// A participant only while pending — a decided match's parts are an archive
	// that handlePatchMatchSchedule already refuses them (403), so offering the
	// button there was only ever a 403 waiting to happen. Suppressed on
	// placeholder cells (no real match row yet).
	const canSchedule = $derived(
		!isPlaceholder &&
			match.status !== "bye" &&
			(isAdmin || (isParticipant && match.status === "pending")),
	);
	// Whether the collapsed played parts are currently disclosed. Reset per
	// match by the parent's {#key match.match_id} remount.
	let showPlayed = $state(false);
	// Schedule rows, played-last-and-collapsed. A long split match accumulates
	// played parts that push the one a viewer actually needs — the NEXT one —
	// below the popover frame's max-h-[85vh] fold, where on a short laptop
	// screen it clips around the sixth row and the overlay scrollbar gives no
	// hint there's more (the report that prompted this was a match on part
	// seven whose only future time sat off-screen). Collapsing keeps the panel
	// short at any viewport height. A part counts as played once partPlayed
	// says so — aged out of LIVE_WINDOW_MS, the same boundary the live/upcoming
	// surfaces draw — so a part being streamed right now stays inline, in
	// order, with the upcoming ones. Played parts render behind a collapsed
	// "N played parts" toggle when there are two or more; with nothing else to
	// show, the most recent played part stays inline so the panel never opens
	// empty. partPlayed reads the shared clock, so a part slides into the
	// played group as it ages out.
	const numberedParts = $derived(
		match.parts.map((part, i) => ({ part, partNumber: i + 1 })),
	);
	const schedule = $derived.by(() => {
		const played = numberedParts.filter(({ part }) => partPlayed(part));
		const ahead = numberedParts.filter(({ part }) => !partPlayed(part));
		// A single count drives the whole partition: the hidden rows are the
		// first `hidden` played ones, the rest render inline. Slicing by that
		// count keeps played order intact without a membership test.
		const hidden =
			played.length < 2
				? 0
				: ahead.length > 0
					? played.length
					: played.length - 1;
		return {
			collapsedCount: hidden,
			rows: [...(showPlayed ? played : played.slice(hidden)), ...ahead],
		};
	});

	// The sittings whose casting seat is still worth advertising, by part id:
	// the shared caster-facing set (upcomingScheduledParts + CAST_GRACE_MS), so
	// this panel, the Cast view, and the matches page's needs-casters filter
	// can't disagree about whether a seat is still open — that helper also owns
	// the pending/non-bye and has-a-time guards. Ids because the filter and the
	// "needs a caster" chip below both test membership: one source, no drift.
	// The helper reads the shared clock, so a sitting falls out as its grace
	// window closes.
	const advertisedPartIds = $derived(
		new Set(
			upcomingScheduledParts([match], CAST_GRACE_MS).map(({ part }) => part.id),
		),
	);
	// Read view splits the old combined parts block into two stacked panels: the
	// schedule (per-part times) and casting (per-part casters + stream links).
	// castingParts keeps each part's original 1-based number so a split match
	// labels "Part N" consistently in both panels. Played parts appear only
	// when they have broadcast info to archive; a sitting still advertising its
	// seat appears regardless — one with nobody signed up is exactly the seat
	// this panel should be recruiting for, and dropping it made a split match's
	// next part vanish from the list (its only trace the schedule row above).
	// The two panels are deliberately not row-for-row: the schedule lists every
	// sitting, casting lists broadcasts plus open seats.
	const castingParts = $derived(
		numberedParts.filter(
			({ part }) =>
				part.casters.length > 0 ||
				part.streams.length > 0 ||
				advertisedPartIds.has(part.id),
		),
	);
	const hasSecondaryActions = $derived(
		canSchedule ||
			canUploadAsParticipant ||
			canUploadAsObserver ||
			canEditMap ||
			canRetroEdit,
	);

	// Substitution availability. Only shown on still-pending matches: the
	// pencil reads as "this is the next game — swap who's playing it" rather
	// than the more confusing "edit the participant on a finished match"
	// (substitution affects the slot's future matches, never the completed
	// one whose snapshot is frozen). Roster edits on past matches are still
	// reachable through the swiss-standings pencil during swiss phase, and
	// through any future pending match during championship. The per-side
	// gate (in the snippet) additionally requires a resolved slot — a TBD
	// side has no occupant to substitute.
	const canSubstitute = $derived(
		isAdmin &&
			onSubstitute !== undefined &&
			tournament.status !== "complete" &&
			match.status === "pending",
	);

	function openSubstitute(side: "a" | "b") {
		substituteSide = side;
		// Seed with the real handle, not the display label (see slotAHandle).
		substituteValue = side === "a" ? slotAHandle : slotBHandle;
		substitutePickedUserId = null;
		substituteError = null;
	}

	function cancelSubstitute() {
		substituteSide = null;
		substitutePickedUserId = null;
		substituteError = null;
	}

	function saveSubstitute() {
		if (substituteSide === null || !onSubstitute) return;
		const trimmed = substituteValue.trim();
		if (!trimmed) {
			substituteError = "Username cannot be empty";
			return;
		}
		const slotId = substituteSide === "a" ? match.slot_a_id : match.slot_b_id;
		if (slotId === null) {
			substituteError = "Bye slot — nothing to substitute";
			return;
		}
		const currentHandle = substituteSide === "a" ? slotAHandle : slotBHandle;
		// No-op when the handle is unchanged and no user was picked to link.
		if (trimmed === currentHandle && substitutePickedUserId === null) {
			cancelSubstitute();
			return;
		}
		onSubstitute(slotId, trimmed, substitutePickedUserId);
		cancelSubstitute();
	}

	function onSubstituteSelectUser(user: UserSearchResult | null) {
		substitutePickedUserId = user?.user_id ?? null;
	}

	// Status chip styling: completed/bye reads as a "done" amber pill, anything
	// else (pending) as a muted neutral pill.
	const statusChipClass = $derived(
		match.status === "complete" || match.status === "bye"
			? "border-amber-300 bg-amber-700/40 text-amber-300"
			: "border-input text-tan opacity-70",
	);

	// Lazily load the match's game blob (all tournament games are public) so the
	// card can show victory type, turns, and the legitimacy sparkline. Winner is
	// taken from the match record, NOT the save: an admin can retro-edit the
	// result to something the save itself wouldn't agree with.
	let gameData = $state<FullGameData | null>(null);
	let gameLoading = $state(false);
	$effect(() => {
		const gid = match.game_id;
		gameData = null;
		if (!gid) return;
		gameLoading = true;
		let cancelled = false;
		cloudApi
			.getPublicGame(gid)
			.then((g) => {
				if (!cancelled) gameData = g;
			})
			.catch(() => {
				if (!cancelled) gameData = null;
			})
			.finally(() => {
				if (!cancelled) gameLoading = false;
			});
		return () => {
			cancelled = true;
		};
	});

	const victoryType = $derived(
		gameData?.game_details.winner_victory_type
			? formatEnum(gameData.game_details.winner_victory_type, "VICTORY_")
			: null,
	);
	const totalTurns = $derived(gameData?.game_details.total_turns ?? null);

	function playerColor(nation: string | null, idx: number): string {
		if (nation) {
			const c = getCivilizationColor(nation);
			if (c) return c;
		}
		return getChartColor(idx);
	}

	const hasSparkline = $derived(
		(gameData?.player_history ?? []).some((p) => p.history.length > 0),
	);

	// Every seat's victory points over the save's end state — the number the
	// game page's Victory Points bar shows. Null where this blob cannot
	// answer (game-detail/victory-points.ts), which leaves the sparkline
	// wholly on the recorded series.
	const victoryPoints = $derived(
		gameData
			? victoryPointsByPlayer({
					parserVersion: gameData.parser_version,
					victoryConditions: gameData.game_details.victory_conditions,
					enabledMods: gameData.game_details.enabled_mods,
					playerHistory: gameData.player_history,
					cities: gameData.city_statistics.cities,
					mapTiles: gameData.map_tiles,
					completedTechs: gameData.completed_techs,
				})
			: null,
	);

	// Per-turn victory-points series per player — mirrors the home-page
	// RecentSaveCard sparkline. Sourced directly from the blob's
	// player_history (which carries `points`), so no reindex is needed here;
	// its last point is the end-state total above.
	const sparklineOption = $derived<ChartOption>({
		animation: false,
		backgroundColor: "transparent",
		grid: { left: 4, right: 4, top: 4, bottom: 4 },
		xAxis: {
			type: "value",
			show: false,
			min: 0,
			max: totalTurns && totalTurns > 0 ? totalTurns : undefined,
		},
		yAxis: { type: "value", show: false, min: 0 },
		tooltip: {
			...CHART_THEME.tooltip,
			trigger: "axis",
			formatter: (params: unknown) => {
				const arr = params as Array<{
					seriesName: string;
					value: [number, number | null];
					color: string;
				}>;
				if (!arr.length) return "";
				const turn = arr[0].value[0];
				// The card has no chart title, so the tooltip names the chart
				// above the comparison.
				return (
					"Victory Points (VP)<br/>" +
					tooltipComparison(
						turnLabel(turn),
						arr.map((p) =>
							tooltipRow(p.color, p.seriesName, formatInteger(p.value[1])),
						),
					)
				);
			},
		},
		series: (gameData?.player_history ?? []).map((p, i) => {
			const color = playerColor(p.nation, i);
			return {
				name: `${p.player_name}${p.nation ? ` (${nationName(p.nation)})` : ""}`,
				type: "line",
				showSymbol: false,
				smooth: true,
				sampling: "lttb",
				lineStyle: { width: 1.5, color },
				// The tooltip swatch and the hover symbol take the series colour
				// from `itemStyle`, not `lineStyle`.
				itemStyle: { color },
				data: withEndStateTotal(
					p.history.map((pt): [number, number | null] => [
						pt.turn,
						pt.points ?? 0,
					]),
					victoryPoints?.get(p.player_id),
				),
			};
		}),
	});

	// Map-instance dropdown: one option per map_pool entry, labelled with the
	// canonical full map label so it matches the rest of the UI.
	const mapSelectOptions = $derived<SelectOption[]>(
		tournament.map_pool.map((e) => ({
			value: e.id,
			label: mapPoolLabel(e, distinguishing, false),
		})),
	);
	const winnerOptions = $derived<SelectOption[]>([
		{ value: match.slot_a_id, label: slotALabel },
		...(match.slot_b_id ? [{ value: match.slot_b_id, label: slotBLabel }] : []),
	]);
	const RETRO_STATUS_OPTIONS: SelectOption[] = [
		{ value: "complete", label: "complete" },
		{ value: "forfeit", label: "forfeit" },
		{ value: "pending", label: "pending" },
	];

	function openMapEdit() {
		mapPoolIdInput = match.map_pool_id ?? "";
		editMode = "map";
	}

	async function saveMapEdit() {
		const ok = await runAction(
			() =>
				cloudApi.patchMatchMap(tournament.tournament_id, match.match_id, {
					map_pool_id: mapPoolIdInput || undefined,
				}),
			{ setBusy: (b) => (busy = b), success: "Map updated" },
		);
		if (ok !== null) editMode = "none";
	}

	function openRetroEdit() {
		retroWinnerSlotId = match.winner_slot_id;
		retroStatus =
			match.status === "pending"
				? "complete"
				: (match.status as "complete" | "forfeit");
		editMode = "retro";
	}

	async function saveRetroEdit() {
		const ok = await runAction(
			() =>
				cloudApi.retroEditMatch(tournament.tournament_id, match.match_id, {
					winner_slot_id: retroWinnerSlotId,
					status: retroStatus,
				}),
			{ setBusy: (b) => (busy = b), success: "Match edited" },
		);
		if (ok !== null) editMode = "none";
	}
</script>

<!-- Inline name + admin substitute-edit affordance. Renders either:
       (a) name + small "edit" link (admin, slot present, not currently editing);
       (b) inline input + ✓ / × (admin, currently editing this side); or
       (c) just the name (non-admin, or this side is the bye slot).
     `side` names the underlying slot (slot_a / slot_b), independent of which
     half of the visual layout it occupies (winner vs loser may swap them). -->
{#snippet nameWithEdit(
	side: "a" | "b",
	label: string,
	avatar: string | null,
	isWinner: boolean,
)}
	{@const slotId = side === "a" ? match.slot_a_id : match.slot_b_id}
	{@const nation = matchSlotNation(match, side)}
	{@const archetype = matchSlotArchetype(match, side)}
	{#if substituteSide === side}
		<span class="inline-flex flex-col gap-0.5">
			<span class="inline-flex items-center gap-1">
				<UserAutocomplete
					value={substituteValue}
					onValueChange={(next) => {
						substituteValue = next;
						substituteError = null;
					}}
					onSelectUser={onSubstituteSelectUser}
					onEnter={saveSubstitute}
					disabled={busy}
					autofocusOnMount
				/>
				<button
					type="button"
					class="text-xs text-tan opacity-70 hover:text-orange hover:opacity-100"
					onclick={saveSubstitute}
					disabled={busy}
					aria-label="Save substitution"
				>
					✓
				</button>
				<button
					type="button"
					class="text-xs text-tan opacity-50 hover:opacity-100"
					onclick={cancelSubstitute}
					disabled={busy}
					aria-label="Cancel"
				>
					×
				</button>
			</span>
			{#if substituteError}
				<span class="text-[10px] text-red-400">{substituteError}</span>
			{/if}
		</span>
	{:else}
		<span
			class="inline-flex min-w-0 items-center gap-1"
			class:text-orange={isWinner}
		>
			{#if nation}
				<SpriteIcon
					category="crests"
					value={nation}
					size={16}
					alt={nationName(nation)}
				/>
			{/if}
			{#if archetype}
				<SpriteIcon
					category="traits-trimmed"
					value={archetypeSpriteKey(archetype)}
					size={16}
					alt={formatArchetype(archetype)}
				/>
			{/if}
			<!-- Avatar + name link to the occupant's profile; the crest (nation),
			     the archetype glyph and the substitute pencil stay outside, so the
			     pencil keeps its own click target right beside the link. -->
			<ProfileLink
				userId={matchSlotUserId(match, side, slotUserIds)}
				slug={matchSlotSlug(match, side, slotSlugs)}
				class="inline-flex min-w-0 items-center gap-1 hover:underline"
			>
				<PlayerAvatar avatarUrl={avatar} size={14} />
				<span class="truncate">{label}</span>
			</ProfileLink>
			{#if canSubstitute && slotId !== null && slotId !== ""}
				<button
					type="button"
					class="shrink-0 text-tan opacity-40 transition-colors hover:text-orange hover:opacity-100"
					onclick={() => openSubstitute(side)}
					disabled={busy}
					aria-label="Substitute player"
					title="Substitute player"
				>
					<svg
						xmlns="http://www.w3.org/2000/svg"
						class="h-3.5 w-3.5"
						viewBox="0 0 20 20"
						fill="currentColor"
						aria-hidden="true"
					>
						<path
							d="M2.695 14.763l-1.262 3.154a.5.5 0 00.65.65l3.155-1.262a4 4 0 001.343-.886L17.5 5.501a2.121 2.121 0 00-3-3L3.58 13.42a4 4 0 00-.885 1.343z"
						/>
					</svg>
				</button>
			{/if}
		</span>
	{/if}
{/snippet}

<!-- The one-off icons for this header's copy buttons: a chat bubble for the
     admin "Copy DM" (the ready-to-paste Discord message) and a megaphone for
     the caster post. The copy glyph and the fresh-copy check are shared
     ($lib/ui/CopyMark, CheckMark) — every copy affordance draws those two. -->
{#snippet iconChat()}
	<svg
		xmlns="http://www.w3.org/2000/svg"
		class="h-3.5 w-3.5"
		fill="none"
		viewBox="0 0 24 24"
		stroke="currentColor"
		stroke-width="2"
		aria-hidden="true"
	>
		<path
			stroke-linecap="round"
			stroke-linejoin="round"
			d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z"
		/>
	</svg>
{/snippet}

{#snippet iconMegaphone()}
	<svg
		xmlns="http://www.w3.org/2000/svg"
		class="h-3.5 w-3.5"
		fill="none"
		viewBox="0 0 24 24"
		stroke="currentColor"
		stroke-width="2"
		aria-hidden="true"
	>
		<path
			stroke-linecap="round"
			stroke-linejoin="round"
			d="M11 5.882V19.24a1.76 1.76 0 01-3.417.592l-2.147-6.15M18 13a3 3 0 100-6M5.436 13.683A4.001 4.001 0 017 6h1.832c4.1 0 7.625-1.234 9.168-3v14c-1.543-1.766-5.067-3-9.168-3H7a3.988 3.988 0 01-1.564-.317z"
		/>
	</svg>
{/snippet}

<!-- Header styled like the bracket section bar (e.g. the "West" / "Championship"
     headers): a surface-raised rounded bar carrying the matchup, the status badge to
     its right, the controls far-right, and bracket · round on a second line. -->
<header
	class="mb-3 rounded-lg px-3 py-2"
	style="background-color: rgb(var(--color-surface-raised));"
>
	<div class="flex items-start justify-between gap-3">
		<div class="min-w-0 flex-1">
			<div class="flex flex-wrap items-center gap-x-2 gap-y-1">
				<h2
					class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-lg font-bold text-tan"
				>
					{#if winnerLabel && winnerSide !== null && loserSide !== null}
						{@render nameWithEdit(winnerSide, winnerLabel, winnerAvatar, true)}
						<span class="mx-1 opacity-50">v</span>
						{#if loserLabel === "Bye"}
							<span class="inline-flex min-w-0 items-center gap-1.5 opacity-50">
								<span class="truncate">Bye</span>
							</span>
						{:else if loserLabel !== null}
							{@render nameWithEdit(loserSide, loserLabel, loserAvatar, false)}
						{/if}
					{:else}
						{@render nameWithEdit("a", slotALabel, slotAAvatar, false)}
						<span class="mx-1 opacity-50">v</span>
						{#if match.slot_b_id !== null}
							{@render nameWithEdit("b", slotBLabel, slotBAvatar, false)}
						{:else}
							<span class="inline-flex min-w-0 items-center gap-1.5">
								<span class="truncate">{slotBLabel}</span>
							</span>
						{/if}
					{/if}
				</h2>
				<span
					class="shrink-0 rounded-full border px-2 py-0.5 text-[11px] {statusChipClass}"
				>
					{isPlaceholder ? "awaiting prior round" : match.status}
				</span>
			</div>
			<div class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
				<span class="text-tan opacity-70">
					{matchBracketLabel(tournament, match)}
					{#if match.round_number}
						· Round {match.round_number}
					{/if}
					{#if match.match_number != null}
						· Match {match.match_number}
					{/if}
				</span>
				{#if threadTitle}
					<CopyButton
						text={() => threadTitle}
						label="Copy thread title"
						title={`Copy "${threadTitle}" for the Discord thread`}
						class="inline-flex items-center justify-center rounded border border-surface p-1 text-tan transition-colors hover:bg-surface-hover hover:text-orange"
					>
						{#snippet children(copied)}
							{#if copied}<CheckMark />{:else}<CopyMark />{/if}
						{/snippet}
					</CopyButton>
				{/if}
				{#if isAdmin && dmText}
					<CopyButton
						text={() => dmText}
						label="Copy DM"
						title="Copy a ready-to-paste Discord DM pairing these two players for their match"
						class="inline-flex items-center justify-center rounded border border-surface p-1 text-tan transition-colors hover:bg-surface-hover hover:text-orange"
					>
						{#snippet children(copied)}
							{#if copied}<CheckMark />{:else}{@render iconChat()}{/if}
						{/snippet}
					</CopyButton>
				{/if}
				{#if casterPostText}
					<CopyButton
						text={() => casterPostText}
						label="Copy caster post"
						title="Copy a 'just scheduled — appreciate a caster!' post for the casters channel"
						class="inline-flex items-center justify-center rounded border border-surface p-1 text-tan transition-colors hover:bg-surface-hover hover:text-orange"
					>
						{#snippet children(copied)}
							{#if copied}<CheckMark />{:else}{@render iconMegaphone()}{/if}
						{/snippet}
					</CopyButton>
				{/if}
			</div>
		</div>
		<div class="flex flex-shrink-0 items-start gap-2">
			<button
				type="button"
				class="text-tan opacity-70 transition-colors hover:text-orange hover:opacity-100"
				onclick={onClose}
				aria-label="Close"
			>
				<svg
					xmlns="http://www.w3.org/2000/svg"
					class="h-5 w-5"
					fill="none"
					viewBox="0 0 24 24"
					stroke="currentColor"
					stroke-width="2"
				>
					<path
						stroke-linecap="round"
						stroke-linejoin="round"
						d="M6 18L18 6M6 6l12 12"
					/>
				</svg>
			</button>
		</div>
	</div>
</header>

<div class="flex flex-col gap-3">
	{#if isPlaceholder}
		<div
			class="rounded-lg p-3 text-xs text-tan opacity-70"
			style="background-color: rgb(var(--color-surface-raised));"
		>
			This match is generated once the prior round finishes. Map, result, and
			uploads aren't available yet — once both feeders report, the real match
			takes over this cell.
		</div>
	{:else if match.game_id}
		<!-- Result card: save-derived stats in three plain columns. -->
		<div
			class="rounded-lg p-3"
			style="background-color: rgb(var(--color-surface-raised));"
		>
			{#if gameLoading && !gameData}
				<p class="text-xs text-tan opacity-60">Loading game…</p>
			{:else if gameData}
				<div class="grid grid-cols-3 gap-3 text-center">
					<div>
						<p
							class="mb-0.5 flex items-center justify-center gap-1 text-[10px] font-bold text-gray-400"
						>
							<SpriteIcon
								category="icons"
								value="ACHIEVEMENT_WIN"
								size={10}
								alt="Winner"
							/>
							Winner
						</p>
						<p
							class="flex items-center justify-center gap-1 text-sm font-bold text-bright"
						>
							<ProfileLink
								userId={winnerUserId}
								slug={winnerSlug}
								class="inline-flex min-w-0 items-center gap-1 hover:underline"
							>
								{#if winnerLabel}
									<PlayerAvatar avatarUrl={winnerAvatar} size={14} />
								{/if}
								<span class="truncate">{winnerLabel ?? "—"}</span>
							</ProfileLink>
						</p>
					</div>
					<div>
						<p
							class="mb-0.5 flex items-center justify-center gap-1 text-[10px] font-bold text-gray-400"
						>
							<SpriteIcon
								category="icons"
								value="VICTORY_NORMAL"
								size={10}
								alt="Victory Type"
							/>
							Victory Type
						</p>
						<p class="truncate text-sm font-bold text-bright">
							{victoryType ?? "—"}
						</p>
					</div>
					<div>
						<p
							class="mb-0.5 flex items-center justify-center gap-1 text-[10px] font-bold text-gray-400"
						>
							<SpriteIcon category="icons" value="TURN" size={10} alt="Turns" />
							Turns
						</p>
						<p class="truncate text-sm font-bold text-bright">
							{totalTurns ?? "—"}
						</p>
					</div>
				</div>
			{/if}
		</div>
		{#if hasSparkline}
			<div
				class="rounded-lg p-3"
				style="background-color: rgb(var(--color-surface-raised));"
			>
				<Chart option={sparklineOption} height="60px" />
			</div>
		{/if}
	{:else if winnerLabel}
		<!-- Decided without a save (forfeit / admin-set result): show only the
		     winner — no save card with empty "—" stats. -->
		<div
			class="rounded-lg p-3"
			style="background-color: rgb(var(--color-surface-raised));"
		>
			<p
				class="mb-0.5 flex items-center gap-1 text-[10px] font-bold text-gray-400"
			>
				<SpriteIcon
					category="icons"
					value="ACHIEVEMENT_WIN"
					size={10}
					alt="Winner"
				/>
				Winner
			</p>
			<p class="flex items-center gap-1 text-sm font-bold text-bright">
				<ProfileLink
					userId={winnerUserId}
					slug={winnerSlug}
					class="inline-flex min-w-0 items-center gap-1 hover:underline"
				>
					<PlayerAvatar avatarUrl={winnerAvatar} size={14} />
					<span class="truncate">{winnerLabel}</span>
				</ProfileLink>
			</p>
		</div>
	{/if}

	{#if mapName || canEditMap}
		<div
			class="rounded-lg p-3"
			style="background-color: rgb(var(--color-surface-raised));"
		>
			<div class="flex items-center gap-1.5 text-sm text-tan">
				<img src={MAP_ICON} alt="" class="h-4 w-4 shrink-0 opacity-80" />
				<span class="truncate" title={mapName ?? undefined}>
					{#if mapName}
						{#if matchEntry && mapInAtlas(matchEntry)}
							<!-- Link the map name to its atlas page (external; not an app
							     route, so resolve() doesn't apply). -->
							<!-- eslint-disable svelte/no-navigation-without-resolve -->
							<a
								href={atlasMapUrl(matchEntry)}
								target="_blank"
								rel="noopener noreferrer"
								class="hover:text-orange hover:underline">{mapName}</a
							>
							<!-- eslint-enable svelte/no-navigation-without-resolve -->
						{:else}{mapName}{/if}
					{:else}<span class="opacity-60">(no map set)</span>{/if}
				</span>
				{#if canEditMap}
					<button
						type="button"
						class="ml-auto shrink-0 text-tan opacity-70 transition-colors hover:text-orange hover:opacity-100 disabled:opacity-50"
						onclick={openMapEdit}
						disabled={busy}
						aria-label="Change map"
						title="Change map"
					>
						<svg
							xmlns="http://www.w3.org/2000/svg"
							class="h-3.5 w-3.5"
							fill="none"
							viewBox="0 0 24 24"
							stroke="currentColor"
							stroke-width="2"
							aria-hidden="true"
						>
							<path
								stroke-linecap="round"
								stroke-linejoin="round"
								d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"
							/>
						</svg>
					</button>
				{/if}
			</div>
		</div>
	{/if}

	<!-- Schedule: per-sitting time(s). "Part N" appears only for a split match;
	     a single-session match reads as one unlabeled row. Casters and stream
	     links live in the Casting panel below. Editing both happens behind the
	     Schedule button. -->
	{#if !isPlaceholder && match.parts.length > 0}
		<div
			class="flex flex-col gap-2 rounded-lg p-3"
			style="background-color: rgb(var(--color-surface-raised));"
		>
			{#if schedule.collapsedCount > 0}
				<button
					type="button"
					class="flex items-center gap-1 self-start text-[10px] font-bold uppercase tracking-wider text-muted transition-colors hover:text-tan"
					onclick={() => (showPlayed = !showPlayed)}
					aria-expanded={showPlayed}
					aria-label={`${showPlayed ? "Collapse" : "Expand"} played parts`}
				>
					<svg
						xmlns="http://www.w3.org/2000/svg"
						class="h-3 w-3 shrink-0 transition-transform"
						class:rotate-90={showPlayed}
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
					{schedule.collapsedCount} played part{schedule.collapsedCount === 1
						? ""
						: "s"}
				</button>
			{/if}
			{#each schedule.rows as { part, partNumber }, i (part.id)}
				<div
					class="flex items-center gap-2 {i > 0 || schedule.collapsedCount > 0
						? 'border-t border-border-subtle pt-2'
						: ''}"
				>
					{#if match.parts.length > 1}
						<span
							class="shrink-0 text-[10px] font-bold uppercase tracking-wider text-muted"
							>Part {partNumber}</span
						>
					{/if}
					{#if part.scheduled_at}
						<div class="flex items-center gap-1.5 text-xs text-tan">
							<svg
								xmlns="http://www.w3.org/2000/svg"
								class="h-4 w-4 shrink-0 opacity-80"
								fill="none"
								viewBox="0 0 24 24"
								stroke="currentColor"
								stroke-width="2"
								aria-hidden="true"
							>
								<rect x="3" y="4" width="18" height="18" rx="2" />
								<path d="M16 2v4M8 2v4M3 10h18" />
							</svg>
							<!-- The relative subtext counts on the UTC calendar, not the viewer's:
							     this line leads with the UTC day and prints the local one only on a
							     rollover, so the day it has to agree with is the half that is always
							     on screen. -->
							<span
								>{formatScheduledWithLocal(part.scheduled_at, use12Hour)}<span
									class="text-muted"
								>
									· {formatRelativeToNow(part.scheduled_at, "utc")}</span
								></span
							>
						</div>
					{:else}
						<span class="text-xs text-muted">Not yet scheduled</span>
					{/if}
				</div>
			{/each}
		</div>
	{/if}

	<!-- Casting: per-sitting casters and their stream links (the broadcast), split
	     out from the schedule above. A sitting appears when it has a caster or
	     stream to show, or when its seat is still open (advertisedPartIds), so a
	     played sitting nobody cast stays out while the next one is listed and
	     flagged. "Part N" labels them when the match is split. -->
	{#if !isPlaceholder && castingParts.length > 0}
		<div
			class="flex flex-col gap-2 rounded-lg p-3"
			style="background-color: rgb(var(--color-surface-raised));"
		>
			{#each castingParts as { part, partNumber }, i (part.id)}
				<div
					class="flex flex-col gap-1.5 {i > 0
						? 'border-t border-border-subtle pt-2'
						: ''}"
				>
					{#if match.parts.length > 1}
						<span
							class="text-[10px] font-bold uppercase tracking-wider text-muted"
							>Part {partNumber}</span
						>
					{/if}
					<!-- Caster on the left, its stream link(s) to the right. -->
					<div class="flex items-start gap-3">
						{#if part.casters.length === 0 && advertisedPartIds.has(part.id)}
							<!-- A sitting with an open seat and nobody signed up — the
							     reason it's listed at all is to advertise it. Same chip as
							     the match tables' flag, so one state reads one way
							     everywhere. shrink-0 keeps the badge intact beside a
							     stream link pinned right. A played part that archived only
							     a stream link keeps rendering just the link, as before. -->
							<span
								class="shrink-0 rounded bg-orange/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-orange"
								>needs a caster</span
							>
						{/if}
						{#if part.casters.length > 0}
							<!-- Streamer first (with avatar), co-casters appended. Each name
							     is its own link, so the co-casters are rendered one at a time
							     rather than joined into a single string; free-text casters
							     carry a null user_id and stay unlinked. -->
							<div
								class="flex min-w-0 flex-1 items-center gap-1 text-xs text-tan"
							>
								<PlayerAvatar
									avatarUrl={part.casters[0].avatar_url}
									size={14}
								/>
								<span class="truncate">
									Cast by <ProfileLink
										userId={part.casters[0].user_id}
										slug={part.casters[0].slug}
										class="hover:underline"
										>{part.casters[0].display_name}</ProfileLink
									>{#if part.casters.length > 1}
										<span class="text-muted"
											>&nbsp;with {#each part.casters.slice(1) as c, i (i)}{i >
												0
													? ", "
													: ""}<ProfileLink
													userId={c.user_id}
													slug={c.slug}
													class="hover:underline">{c.display_name}</ProfileLink
												>{/each}</span
										>{/if}
								</span>
							</div>
						{/if}
						{#if part.streams.length > 0}
							<!-- Stream links (youtube/twitch), validated host-side; external
							     URLs, so resolve() doesn't apply. ml-auto pins them right even
							     when a sitting has a stream but no named caster. Keyed by index:
							     the same URL may legitimately appear twice (two labels), and
							     order is the identity — the list is replaced wholesale on save. -->
							<!-- eslint-disable svelte/no-navigation-without-resolve -->
							<div class="ml-auto flex shrink-0 flex-col items-end gap-1">
								{#each part.streams as stream, vi (vi)}
									<a
										href={stream.url}
										target="_blank"
										rel="noopener noreferrer"
										class="inline-flex items-center gap-1.5 text-xs text-tan hover:underline"
									>
										<span class="truncate"
											>{stream.label?.trim() || "Stream"}</span
										>
										<svg
											xmlns="http://www.w3.org/2000/svg"
											class="h-4 w-4 shrink-0"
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
									</a>
								{/each}
							</div>
							<!-- eslint-enable svelte/no-navigation-without-resolve -->
						{/if}
					</div>
				</div>
			{/each}
		</div>
	{/if}

	{#if editMode === "map"}
		<div
			class="flex flex-col gap-2 rounded-lg p-3"
			style="background-color: rgb(var(--color-surface-raised));"
		>
			<h3 class="text-xs font-bold text-tan">Change map</h3>
			<label class="text-xs text-tan">
				Map
				<Select
					value={mapPoolIdInput}
					onChange={(v) => (mapPoolIdInput = v ?? "")}
					options={mapSelectOptions}
					placeholder="(no map set)"
					ariaLabel="Map"
					class="mt-1 w-full"
				/>
			</label>
			<FormFooter
				onCancel={() => (editMode = "none")}
				onConfirm={saveMapEdit}
				confirmLabel="Save"
				{busy}
			/>
		</div>
	{:else if editMode === "retro"}
		<div
			class="flex flex-col gap-2 rounded-lg p-3"
			style="background-color: rgb(var(--color-surface-raised));"
		>
			<h3 class="text-xs font-bold text-tan">{retroEditLabel}</h3>
			<label class="text-xs text-tan">
				Winner
				<Select
					value={retroWinnerSlotId ?? ""}
					onChange={(v) => (retroWinnerSlotId = v)}
					options={winnerOptions}
					placeholder="Select winner"
					disabled={retroStatus === "pending"}
					ariaLabel="Winner"
					class="mt-1 w-full"
				/>
			</label>
			<label class="text-xs text-tan">
				Status
				<Select
					value={retroStatus}
					onChange={(v) => {
						const s = (v ?? "complete") as typeof retroStatus;
						retroStatus = s;
						if (s === "pending") retroWinnerSlotId = null;
					}}
					options={RETRO_STATUS_OPTIONS}
					ariaLabel="Status"
					class="mt-1 w-full"
				/>
			</label>
			<FormFooter
				onCancel={() => (editMode = "none")}
				onConfirm={saveRetroEdit}
				confirmLabel="Save"
				{busy}
			/>
		</div>
	{/if}

	<!-- Footer actions: match controls on the left, "View full game" on the
	     right, all sharing the same bordered-tan button style. -->
	{#if hasSecondaryActions || match.game_id}
		<div class="flex flex-wrap items-center justify-between gap-2">
			<div class="flex flex-wrap items-center gap-2">
				{#if canSchedule}
					<SchedulePopover {match} {tournament} />
				{/if}
				{#if canUploadAsParticipant}
					<a
						class="inline-flex items-center gap-1.5 rounded border border-input px-2.5 py-1 text-xs text-tan transition-colors hover:border-orange hover:text-orange"
						href="{resolve(
							'/upload',
						)}?tournament_match_id={match.match_id}&return_slug={tournament.slug}"
					>
						<svg
							xmlns="http://www.w3.org/2000/svg"
							class="h-3.5 w-3.5"
							fill="none"
							viewBox="0 0 24 24"
							stroke="currentColor"
							stroke-width="2"
							aria-hidden="true"
						>
							<path
								stroke-linecap="round"
								stroke-linejoin="round"
								d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M12 4v12m0-12l-4 4m4-4l4 4"
							/>
						</svg>
						{match.game_id ? "Replace save" : "Upload save"}
					</a>
				{/if}
				{#if canUploadAsObserver}
					<a
						class="inline-flex items-center gap-1.5 rounded border border-input px-2.5 py-1 text-xs text-tan transition-colors hover:border-orange hover:text-orange"
						href="{resolve(
							'/upload',
						)}?tournament_match_id={match.match_id}&return_slug={tournament.slug}&observer=1"
					>
						<svg
							xmlns="http://www.w3.org/2000/svg"
							class="h-3.5 w-3.5"
							fill="none"
							viewBox="0 0 24 24"
							stroke="currentColor"
							stroke-width="2"
							aria-hidden="true"
						>
							<path
								stroke-linecap="round"
								stroke-linejoin="round"
								d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M12 4v12m0-12l-4 4m4-4l4 4"
							/>
						</svg>
						{match.game_id ? "Replace save" : "Upload save (observer)"}
					</a>
				{/if}
				{#if canRetroEdit}
					<button
						type="button"
						class="inline-flex items-center gap-1.5 rounded border border-input px-2.5 py-1 text-xs text-tan transition-colors hover:border-orange hover:text-orange disabled:opacity-50"
						onclick={openRetroEdit}
						disabled={busy}
					>
						<svg
							xmlns="http://www.w3.org/2000/svg"
							class="h-3.5 w-3.5"
							fill="none"
							viewBox="0 0 24 24"
							stroke="currentColor"
							stroke-width="2"
							aria-hidden="true"
						>
							<path
								stroke-linecap="round"
								stroke-linejoin="round"
								d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"
							/>
						</svg>
						{retroEditLabel}
					</button>
				{/if}
			</div>
			{#if match.game_id}
				<a
					class="inline-flex items-center gap-1.5 rounded border border-input px-2.5 py-1 text-xs text-tan transition-colors hover:border-orange hover:text-orange"
					href={resolve("/games/[id]", { id: match.game_id })}
				>
					View full game
				</a>
			{/if}
		</div>
	{/if}
</div>
