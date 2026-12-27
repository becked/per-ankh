<script lang="ts">
	// Momentum chart + detail panel, the owglick momentum viewer's interaction
	// rebuilt per-ankh: one line for P(first player), the area between the line
	// and the 50% midline filled in whoever-leads' colour, and the numbers for
	// the hovered turn in a stable panel below the chart — hover explores,
	// click pins. No tooltip, no commentary: the panel is the data.
	import { untrack } from "svelte";
	import { fade } from "svelte/transition";
	import type { ChartOption, ECharts, LineSeriesOption } from "$lib/echarts";
	import type { EventLog } from "$lib/types/EventLog";
	import type { CityInfo } from "$lib/types/CityInfo";
	import type { MomentumSummary } from "$lib/api-cloud";
	import {
		ownershipChangeTurn,
		type TileOwnershipEntry,
	} from "$lib/parser/types";
	import { cityName } from "$lib/utils/formatting";
	import { CLAUSE_END, escapeRegExp } from "$lib/utils/regex";
	import {
		CHART_THEME,
		CHART_REFERENCE_LINE_COLOR,
		CHART_ACCENT_COLOR,
	} from "$lib/config";
	import { toRgba } from "$lib/utils/color";
	import {
		MILITARY_POWER_COLOR,
		YIELD_COLORS,
	} from "$lib/generated/yield-colors";
	import { WONDER_CULTURE_PREREQ } from "$lib/generated/wonders";
	import Chart from "$lib/Chart.svelte";
	import { MOMENTUM_TITLE } from "./duel-momentum";
	import { ECO5, type MomentumCurve, type MomentumPoint } from "./momentum";
	import {
		DIM_NAMES,
		ECO_NAMES,
		logRowsFor,
		militaryLossesFor,
		type SummaryRow,
	} from "./momentum-rows";
	import {
		cityOwner,
		getSpritePath,
		improvementDisplayName,
		type DetailPlayer,
		type SpriteCategory,
	} from "./helpers";
	import SpriteIcon from "./SpriteIcon.svelte";
	import PanelInset from "$lib/ui/PanelInset.svelte";

	let {
		curve,
		a,
		b,
		players,
		cities,
		tileOwnershipHistory,
		eventLogs = [],
		summary = null,
	}: {
		curve: MomentumCurve;
		/** The two duellists, curve orientation: p = P(`a` wins). */
		a: DetailPlayer;
		b: DetailPlayer;
		/** Every player, `a` and `b` among them: the nations the summary names. */
		players: DetailPlayer[];
		/** The cities the summary names. */
		cities: CityInfo[];
		/** Who held each city's tile when, for a city's holder at a turn. */
		tileOwnershipHistory: TileOwnershipEntry[];
		eventLogs?: EventLog[];
		/** The Worker's written summary (issue #406); null shows none. */
		summary?: MomentumSummary | null;
	} = $props();

	// The card has two sides — the chart and the notes on how it's computed —
	// switched by the corner icon and crossfaded in place, the same way the
	// tournament page switches bracket and standings.
	let side = $state<"chart" | "about">("chart");

	// Hover explores, click pins; the panel always shows *some* turn, so it
	// starts pinned on the last point (the finished position).
	let pinned = $state<number | null>(null);

	// ─── Summary arrival ──────────────────────────────────────────────
	// GameMomentum can hand over a summary after the panel is drawn, when its
	// poll finds the one this view started. The summary's column (its row,
	// below lg) then opens over SUMMARY_OPEN_MS and the text fades in, instead
	// of the detail card snapping to two thirds in one frame. In a column the
	// text waits until the column is open: laid out at the column's opening
	// widths, it wraps a word to a line and stretches the row while the column
	// opens. A summary the panel is drawn with shows at once. Reduced motion
	// drops the opening, the wait and the fade (.summary-grid in the styles).
	const SUMMARY_OPEN_MS = 300;
	let summaryArrival = $state<"none" | "opening" | "open">("none");
	// Whether the last run saw a summary; null before the first run, so a
	// summary the panel is drawn with is not an arrival.
	let hadSummary: boolean | null = null;
	$effect(() => {
		const has = summary != null;
		const arrived = hadSummary === false && has;
		hadSummary = has;
		if (!arrived) {
			if (!has) summaryArrival = "none";
			return;
		}
		summaryArrival = "opening";
		const timer = setTimeout(() => (summaryArrival = "open"), SUMMARY_OPEN_MS);
		// A summary that changes again before the column is open (the route
		// moving to another game) ends the wait, so the text is never held.
		return () => {
			clearTimeout(timer);
			summaryArrival = "open";
		};
	});
	let hovered = $state<number | null>(null);
	const shown = $derived(
		hovered ?? pinned ?? Math.max(0, curve.points.length - 1),
	);

	// A turning point pins the panel on its range's last turn. The Worker
	// scored the same curve, so the turn is a point of this one; the last point
	// at or before it covers a blob reparsed since the summary was written,
	// which nothing regenerates.
	function pointIndexAt(turn: number): number {
		let at = 0;
		curve.points.forEach((pt, i) => {
			if (pt.turn <= turn) at = i;
		});
		return at;
	}

	// The turning point the panel is pinned on, as a range of point indices:
	// the one whose last turn is the pinned point, the same match that marks
	// its button pressed. A chart click on that point selects it too.
	const pinnedRange = $derived.by<{ start: number; end: number } | null>(() => {
		if (pinned == null || !summary) return null;
		const point = summary.points.find(
			(p) => pointIndexAt(p.end_turn) === pinned,
		);
		return point
			? { start: pointIndexAt(point.start_turn), end: pinned }
			: null;
	});

	// The pinned turning point's tint: its range on the chart and its row in
	// the summary's list.
	const PINNED_TINT = toRgba(CHART_ACCENT_COLOR, 0.15);

	// The curve's marks: the 50% midline, the pinned turn in the accent of the
	// axis pointer's turn label, and the pinned turning point's range. A
	// category axis reads a number as an index, and `at` and the range are
	// indices. The range is an empty list rather than an absent key, because a
	// pin change applies these in merge mode, and a merge keeps a mark the
	// option leaves out.
	function curveMarks(
		at: number | null,
		range: { start: number; end: number } | null,
	): Pick<LineSeriesOption, "markLine" | "markArea"> {
		return {
			markLine: {
				silent: true,
				symbol: "none",
				label: { show: false },
				lineStyle: {
					color: CHART_REFERENCE_LINE_COLOR,
					type: "solid",
					width: 1,
				},
				data: [
					{ yAxis: 50 },
					...(at != null
						? [{ xAxis: at, lineStyle: { color: CHART_ACCENT_COLOR } }]
						: []),
				],
			},
			markArea: {
				silent: true,
				itemStyle: { color: PINNED_TINT },
				data: range ? [[{ xAxis: range.start }, { xAxis: range.end }]] : [],
			},
		};
	}

	// ─── Chart ────────────────────────────────────────────────────────
	// The owglick look: one line, and the area between it and the 50% midline
	// filled in whoever-leads' colour — above the midline `a`'s fill, below it
	// `b`'s. Two silent clamped series carry the fills (max(p,50) / min(p,50)
	// with the area anchored at 50), so no visualMap is needed.
	const chartOption = $derived<ChartOption>({
		...CHART_THEME,
		title: { ...CHART_THEME.title, text: MOMENTUM_TITLE },
		tooltip: { show: false },
		grid: { left: 44, right: 16, top: 44, bottom: 32 },
		xAxis: {
			type: "category",
			data: curve.points.map((pt) => pt.turn),
			// `type: "none"` draws no pointer line — the highlighted point on the
			// curve and the turn label under the axis already say where the
			// reader is. The component stays live either way: it still snaps to
			// the nearest turn and still emits updateAxisPointer, which is what
			// drives the panel below (ECharts builds the label outside the
			// pointer-graphic branch).
			axisPointer: {
				show: true,
				snap: true,
				type: "none",
				label: { backgroundColor: CHART_ACCENT_COLOR, color: "#FFFFFF" },
			},
		},
		yAxis: {
			type: "value",
			min: 0,
			max: 100,
			axisLabel: { formatter: "{value}%" },
		},
		series: [
			{
				type: "line",
				silent: true,
				showSymbol: false,
				data: curve.points.map((pt) =>
					Math.max(50, Math.round(pt.p * 1000) / 10),
				),
				// The axis pointer highlights every series it crosses, and these
				// two clamp to 50, so the midline would grow a dot of its own.
				// `symbol: "none"` is what suppresses it: LineView.highlight
				// builds its temporary symbol without consulting
				// `emphasis.disabled`, but a "none" symbol draws no path.
				symbol: "none",
				lineStyle: { opacity: 0 },
				areaStyle: { origin: 50, color: a.color, opacity: 0.22 },
			},
			{
				type: "line",
				silent: true,
				showSymbol: false,
				data: curve.points.map((pt) =>
					Math.min(50, Math.round(pt.p * 1000) / 10),
				),
				// The axis pointer highlights every series it crosses, and these
				// two clamp to 50, so the midline would grow a dot of its own.
				// `symbol: "none"` is what suppresses it: LineView.highlight
				// builds its temporary symbol without consulting
				// `emphasis.disabled`, but a "none" symbol draws no path.
				symbol: "none",
				lineStyle: { opacity: 0 },
				areaStyle: { origin: 50, color: b.color, opacity: 0.22 },
			},
			{
				type: "line",
				showSymbol: false,
				data: curve.points.map((pt) => Math.round(pt.p * 1000) / 10),
				lineStyle: { width: 2 },
				itemStyle: { color: a.color },
				// Read untracked, so a pin change does not rebuild the option:
				// Chart applies a new option whole, which drops the axis pointer
				// under a resting mouse until it moves, and a chart click pins
				// with the mouse resting on the chart. The effect below applies
				// pin changes; a rebuild for any other reason draws the pin as it
				// stands.
				...untrack(() => curveMarks(pinned, pinnedRange)),
			},
		],
	});

	let chart = $state<ECharts | null>(null);

	// Pin changes reach the chart here, in merge mode, which leaves the axis
	// pointer in place. It also runs when Chart hands over a new instance,
	// which the {#key side} flip does, and draws the pin on it.
	$effect(() => {
		const marks = curveMarks(pinned, pinnedRange);
		chart?.setOption({ series: [{}, {}, marks] });
	});

	function wireChart(instance: ECharts): void {
		chart = instance;
		instance.on("updateAxisPointer", (e) => {
			const info = (e as { axesInfo?: { value: number }[] }).axesInfo?.[0];
			if (info != null) hovered = info.value;
		});
		instance.getZr().on("click", () => {
			if (hovered != null) pinned = hovered;
		});
		instance.getZr().on("globalout", () => {
			hovered = null;
		});
	}

	// ─── Panel data for the shown turn ────────────────────────────────
	const pt = $derived(curve.points[shown]);
	const prev = $derived(shown > 0 ? curve.points[shown - 1] : null);
	const aLeads = $derived(pt.p >= 0.5);
	const leader = $derived(aLeads ? a : b);
	const leadPct = $derived(Math.round((aLeads ? pt.p : 1 - pt.p) * 100));

	type BarRow = { dim: string; v: number };
	type Bars = { pos: BarRow[]; neg: BarRow[]; max: number };

	/** Display floor for a bar — below this a row is noise, not a story. */
	const BAR_MIN = 0.03;
	/** Everything that moved at all; lv/ch are rounded to 2dp, so ties drop. */
	const BAR_MIN_ANY = 0.01;

	// Contributions flipped toward the named player, so positive always means
	// "helped them"; split into helping and working-against.
	function bars(vals: number[], towardA: boolean, min: number): Bars {
		const sgn = towardA ? 1 : -1;
		const rows = curve.dims
			.map((dim, j) => ({ dim, v: Math.round(vals[j] * sgn * 100) / 100 }))
			.filter((r) => Math.abs(r.v) >= min);
		return {
			pos: rows.filter((r) => r.v > 0).sort((x, y) => y.v - x.v),
			neg: rows.filter((r) => r.v < 0).sort((x, y) => x.v - y.v),
			max: Math.max(...rows.map((r) => Math.abs(r.v)), 0.2),
		};
	}

	// Bar sets take a point and its predecessor and nothing else, so the code
	// that renders the shown turn can also run over the whole curve when the
	// panel reserves its height.
	const levelBarsFor = (p: MomentumPoint): Bars =>
		bars(p.lv, p.p >= 0.5, BAR_MIN);

	// BAR_MIN is per-dimension while the header quotes their sum, so five
	// dimensions each moving just under the floor still add to a move the
	// header prints. When that happens, drop the floor rather than caption a
	// non-zero header with "no dimension moved much" — the bars and the
	// header describe the same number and must never disagree.
	function changeBarsFor(
		p: MomentumPoint,
		before: MomentumPoint | null,
	): Bars | null {
		if (!before) return null;
		const towardA = p.p - before.p >= 0;
		const shownBars = bars(p.ch, towardA, BAR_MIN);
		if (shownBars.pos.length > 0 || shownBars.neg.length > 0) return shownBars;
		const movedPts = Math.round(Math.abs(p.p - before.p) * 100);
		return movedPts > 0 ? bars(p.ch, towardA, BAR_MIN_ANY) : shownBars;
	}

	const levelBars = $derived(levelBarsFor(pt));
	const delta = $derived(prev ? pt.p - prev.p : 0);
	const deltaPts = $derived(Math.round(Math.abs(delta) * 100));
	const gainerIsA = $derived(delta >= 0);
	const gainer = $derived(gainerIsA ? a : b);
	const changeBars = $derived(changeBarsFor(pt, prev));

	// Key stats: each side's own numbers, leader-per-row coloured.
	const STAT_ROWS: { dim: string; index: number; dp: number }[] = [
		{ dim: "growth", index: 0, dp: 1 },
		{ dim: "orders", index: 1, dp: 1 },
		{ dim: "science", index: 2, dp: 1 },
		{ dim: "mil", index: 3, dp: 0 },
	];
	const fmtStat = (v: number, dp: number): string =>
		dp ? v.toFixed(1) : Math.round(v).toLocaleString("en-US");

	// The turn summary: the military power losses, then at most four logged
	// rows for the window (momentum-rows.ts, which the Worker's summary shares).
	const summaryFor = (
		p: MomentumPoint,
		before: MomentumPoint | null,
	): SummaryRow[] => [
		...militaryLossesFor(p, before, { a: a.label, b: b.label }),
		...logRowsFor(p, before, eventLogs).slice(0, 4),
	];

	const summaryRows = $derived(summaryFor(pt, prev));

	// ─── Reserved height ──────────────────────────────────────────────
	// The panel hangs off a hover target, so it must not resize as the pointer
	// crosses the chart. Every row that varies turn to turn is one text line
	// (py-0.5 + text-xs), so reserving the largest row count this game ever
	// reaches pins the layout for the whole curve. The counts come from the same
	// functions that render, so a reservation can never disagree with what lands
	// in it.
	const ROW_REM = 1.25;
	const reserve = (rows: number): string => `min-height: ${rows * ROW_REM}rem;`;
	const pointBefore = (i: number): MomentumPoint | null =>
		i > 0 ? curve.points[i - 1] : null;

	const maxBarRows = $derived.by(() =>
		curve.points.reduce((most, p, i) => {
			const lv = levelBarsFor(p);
			// The "against …" caption between the two groups is a row of its own.
			const lvRows =
				lv.pos.length + lv.neg.length + (lv.neg.length > 0 ? 1 : 0);
			const ch = changeBarsFor(p, pointBefore(i));
			// An empty change set still prints "no dimension moved much".
			const chRows = ch ? Math.max(ch.pos.length + ch.neg.length, 1) : 0;
			return Math.max(most, lvRows, chRows);
		}, 0),
	);

	const maxSummaryRows = $derived.by(() =>
		curve.points.reduce(
			(most, p, i) => Math.max(most, summaryFor(p, pointBefore(i)).length),
			0,
		),
	);

	// Each dimension the summary names: the game's icon, drawn before the
	// dimension's values, and the colour its name is written in. The summary's
	// checks hold a sentence to these exact names.
	type SummaryDim = { category: SpriteCategory; value: string; color: string };
	const YIELD_COLOR: Readonly<Record<string, string>> = YIELD_COLORS;
	const yieldDim = (y: string): SummaryDim => ({
		category: "yields",
		value: y,
		color: YIELD_COLOR[y],
	});
	const SUMMARY_DIMS: ReadonlyMap<string, SummaryDim> = new Map([
		[DIM_NAMES.growth, yieldDim("YIELD_GROWTH")],
		[DIM_NAMES.orders, yieldDim("YIELD_ORDERS")],
		[DIM_NAMES.science, yieldDim("YIELD_SCIENCE")],
		// The icon the Overview's Military Power column draws.
		[
			DIM_NAMES.mil,
			{ category: "icons", value: "MILITARY", color: MILITARY_POWER_COLOR },
		],
		...ECO5.map((y, k): [string, SummaryDim] => [ECO_NAMES[k], yieldDim(y)]),
	]);
	// Each nation by its label, as the summary names a side (playerLabels, on
	// the Worker and here), with the player whose crest is drawn before it.
	const nationPlayers = $derived(new Map(players.map((p) => [p.label, p])));
	const playerColors = $derived(
		new Map(players.map((p) => [p.playerId, p.color])),
	);

	// Each city by its name as the game writes it, with its tile's changes of
	// hands in turn order and the tribe holding it at save time. A blob parsed
	// before PARSER_VERSION 2.20.0 has no tile_xml_id, so its cities have no
	// holder to colour.
	const cityHistory = $derived.by(() => {
		const tiles = new Set(cities.map((c) => c.tile_xml_id));
		const rows = tileOwnershipHistory
			.filter((e) => tiles.has(e.tile_xml_id))
			.sort((x, y) => x.turn - y.turn);
		return new Map(
			cities.map((c) => [
				cityName(c.city_name),
				{
					rows: rows.filter((e) => e.tile_xml_id === c.tile_xml_id),
					tribe: c.tribe,
				},
			]),
		);
	});

	// The colour of a city's holder at a turn, by its tile's last change of
	// hands by then, as the city card reads it. A player's city takes the
	// player's colour. A city no player holds takes the colour of the tribe
	// holding it at save time, because <Tribe> is a current value and not a
	// history: the game writes it only under `City.isTribe()` (City.cs:1263).
	// The city card names every such span the same way. A city not yet
	// founded has no holder.
	function cityColorAt(name: string, turn: number): string | undefined {
		const city = cityHistory.get(name);
		const held = city?.rows
			.filter((e) => ownershipChangeTurn(e.turn) <= turn)
			.at(-1);
		if (city == null || held == null) return undefined;
		return held.owner_player_xml_id != null
			? playerColors.get(held.owner_player_xml_id)
			: cityOwner(null, city.tribe).color;
	}

	// A name's colour: a dimension's, or the colour of the city's holder at
	// the turn.
	const nameColor = (name: string, turn: number): string | undefined =>
		SUMMARY_DIMS.get(name)?.color ?? cityColorAt(name, turn);

	// Each wonder's name as the game writes it, without its article, longest
	// first. The summary writes both "The Ziggurat" and "the Ziggurat".
	const WONDER_NAMES = Object.keys(WONDER_CULTURE_PREREQ)
		.map((w) => improvementDisplayName(w).replace(/^The /, ""))
		.sort((x, y) => y.length - x.length)
		.map(escapeRegExp)
		.join("|");

	// A name (group 1): a dimension's, a nation's or a city's, longest first so
	// "Greece (Moroten)" is not read as "Greece". Or a wonder's (group 2), with
	// "The" when the summary capitalises it. A name is tried first, so a city
	// the game names like a wonder ("Heliopolis") is read as the city unless
	// "The" comes before it. Both are bounded by any letter, so "Āmul" matches
	// where \b would not. Or a number as the Worker writes one (1,140 or
	// 28.0); the \b before it skips a turn such as T107.
	const summaryToken = $derived.by(() => {
		const names = [
			...new Set([
				...SUMMARY_DIMS.keys(),
				...nationPlayers.keys(),
				...cityHistory.keys(),
			]),
		]
			.sort((x, y) => y.length - x.length)
			.map(escapeRegExp);
		return new RegExp(
			`(?<![\\p{L}\\p{N}])(?:(${names.join("|")})|((?:The )?(?:${WONDER_NAMES})))(?![\\p{L}\\p{N}])|\\b\\d+(?:,\\d{3})*(?:\\.\\d+)?\\b`,
			"gu",
		);
	});
	type SummaryPart = {
		text: string;
		color?: string;
		wonder?: boolean;
		dim?: string;
		player?: DetailPlayer;
	};

	// The summary's text in parts: each nation's name with its player, each
	// other name with its colour (a city's at `turn`), each wonder's name
	// (kept apart so a city named like it is not coloured), each number with
	// the dimension it is a value of, and the text between. A number belongs
	// to the dimension named nearest before it in its clause, or else the
	// nearest after it ("lost 1,240 Military Power"). A number in a clause
	// that names no dimension belongs to none.
	function summaryParts(text: string, turn: number): SummaryPart[] {
		const ends = [...text.matchAll(CLAUSE_END)].map((m) => m.index);
		const tokens = [...text.matchAll(summaryToken)].map((m) => ({
			at: m.index,
			text: m[0],
			name: m[1] != null,
			wonder: m[2] != null,
			dim: SUMMARY_DIMS.has(m[0]),
			clause: ends.filter((e) => e < m.index).length,
		}));
		const parts: SummaryPart[] = [];
		let last = 0;
		for (const t of tokens) {
			if (t.at > last) parts.push({ text: text.slice(last, t.at) });
			if (t.wonder) {
				parts.push({ text: t.text, wonder: true });
			} else if (t.name) {
				// A dimension's name is read first. "Carthage" is a nation and a
				// city name in the game's text, and is read as the nation.
				const player = t.dim ? undefined : nationPlayers.get(t.text);
				parts.push(
					player
						? { text: t.text, player }
						: { text: t.text, color: nameColor(t.text, turn) },
				);
			} else {
				const names = tokens.filter((n) => n.dim && n.clause === t.clause);
				const owner =
					names.filter((n) => n.at < t.at).at(-1) ??
					names.find((n) => n.at > t.at);
				parts.push({ text: t.text, dim: owner?.text });
			}
			last = t.at + t.text.length;
		}
		if (last < text.length) parts.push({ text: text.slice(last) });
		return parts;
	}

	const playerFor = (name: string | null): DetailPlayer | null =>
		name === a.player_name || name === a.label
			? a
			: name === b.player_name || name === b.label
				? b
				: null;
</script>

<!-- The summary's text with each dimension's name in the game's colour for
     it, each nation's in semibold after its crest, each city's in the colour
     of its holder at `turn`, and each wonder's plain. Each dimension's
     values follow the game's icon, sized to the text. A value or nation
     whose sprite does not resolve is drawn bare, because SpriteIcon renders
     nothing for it. -->
{#snippet summaryText(text: string, turn: number)}
	{#each summaryParts(text, turn) as part, k (k)}{@const sprite = part.dim
			? SUMMARY_DIMS.get(part.dim)
			: undefined}{#if part.wonder}{part.text}{:else if part.player}<span
				class="whitespace-nowrap font-semibold"
				>{#if part.player.nation && getSpritePath("crests", part.player.nation)}<span
						class="mr-[0.2em] inline-flex align-baseline"
						><SpriteIcon
							category="crests"
							value={part.player.nation}
							size="0.85em"
						/></span
					>{/if}{part.text}</span
			>{:else if part.color}<span style:color={part.color}>{part.text}</span
			>{:else if sprite && getSpritePath(sprite.category, sprite.value)}<span
				class="whitespace-nowrap"
				><span class="mr-[0.2em] inline-flex align-baseline" title={part.dim}
					><SpriteIcon
						category={sprite.category}
						value={sprite.value}
						size="0.85em"
						alt={part.dim}
					/></span
				>{part.text}</span
			>{:else}{part.text}{/if}{/each}
{/snippet}

{#snippet barRows(rows: BarRow[], max: number, own: string, other: string)}
	{#each rows as r (r.dim)}
		<div class="flex items-center gap-2 py-0.5 text-xs">
			{#if r.dim === "eco"}
				<!-- The game has no word for the five yields together, so the bar
				     is labelled with their icons, each in a fixed slot because
				     SpriteIcon renders nothing for a sprite it cannot resolve. -->
				<span class="flex w-24 flex-none items-center gap-0.5">
					{#each ECO5 as y, k (y)}
						<span class="flex w-3 flex-none">
							<SpriteIcon
								category="yields"
								value={y}
								size={12}
								alt={ECO_NAMES[k]}
							/>
						</span>
					{/each}
				</span>
			{:else}
				<span class="w-24 flex-none text-tan">{DIM_NAMES[r.dim]}</span>
			{/if}
			<span
				class="h-2 flex-1 overflow-hidden rounded-sm"
				style="background-color: rgb(var(--color-surface));"
			>
				<span
					class="block h-full rounded-sm"
					style="width: {Math.round(
						(Math.abs(r.v) / max) * 100,
					)}%; background-color: {r.v > 0 ? own : other};"
				></span>
			</span>
			<span
				class="w-12 text-right font-mono tabular-nums"
				style="color: {r.v > 0 ? own : other};"
				>{r.v > 0 ? "+" : "−"}{Math.abs(r.v).toFixed(2)}</span
			>
		</div>
	{/each}
{/snippet}

<div
	class="relative rounded-lg p-4"
	style="background-color: rgb(var(--color-surface));"
>
	<button
		type="button"
		onclick={() => (side = side === "about" ? "chart" : "about")}
		class="absolute right-3 top-3 z-10 cursor-pointer p-1.5 text-tan transition-colors hover:text-white"
		aria-label={side === "about"
			? "Back to the chart"
			: "How momentum is calculated"}
	>
		<svg
			xmlns="http://www.w3.org/2000/svg"
			class="block h-4 w-4"
			fill="none"
			viewBox="0 0 24 24"
			stroke="currentColor"
			stroke-width="2"
			aria-hidden="true"
		>
			<path
				stroke-linecap="round"
				stroke-linejoin="round"
				d={side === "about"
					? "M6 18L18 6M6 6l12 12"
					: "M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"}
			/>
		</svg>
	</button>

	<div class="view-stack">
		{#key side}
			<div
				class="view-pane"
				in:fade={{ duration: 200 }}
				out:fade={{ duration: 200 }}
			>
				{#if side === "about"}
					<h3 class="mb-3 text-center text-xl font-bold text-white">
						{MOMENTUM_TITLE}
					</h3>
					<div class="grid gap-x-6 gap-y-3 md:grid-cols-2">
						<section>
							<div
								class="mb-1 text-[11px] font-bold uppercase tracking-wide text-tan"
							>
								The curve
							</div>
							<p class="text-xs leading-relaxed text-bright">
								One point per turn: the model's probability that <b
									style="color: {a.color};">{a.label}</b
								>
								was ahead, with the gap to the 50% midline filled in whoever leads
								—
								<b style="color: {a.color};">{a.label}</b>
								above it, <b style="color: {b.color};">{b.label}</b> below. Hover
								a turn to read it out below the chart, click to pin it. It is a retrospective
								reading of a finished game, not a forecast: a turn is weighted by
								how far through the match it falls, which needs the final turn to
								be known.
							</p>
						</section>

						<section>
							<div
								class="mb-1 text-[11px] font-bold uppercase tracking-wide text-tan"
							>
								What is scored
							</div>
							<p class="text-xs leading-relaxed text-bright">
								Five differences between the two players at each turn: Growth,
								Orders and Science per turn; Money, Food, Iron, Stone and Wood,
								±1 for each one a side makes more of per turn; and the gap in
								Military Power relative to the two sides' average, since
								Military Power grows many times over across a match. Each
								difference is divided by how far apart duellists typically are
								at that turn, multiplied by a fitted weight and summed into
								log-odds, which the logistic curve turns into the percentage.
								The weights are fitted separately for successive stages of a
								game and interpolated between them, so the same lead is worth
								different amounts at T20 and at T80.
							</p>
						</section>

						<section>
							<div
								class="mb-1 text-[11px] font-bold uppercase tracking-wide text-tan"
							>
								The numbers
							</div>
							<p class="text-xs leading-relaxed text-bright">
								Each side's own figures at the shown turn — Growth, Orders and
								Science per turn, and Military Power — with the higher of the
								pair in that player's colour. The model reads only the
								difference between the two; these are here raw so the arithmetic
								can be checked against the game.
							</p>
						</section>

						<section>
							<div
								class="mb-1 text-[11px] font-bold uppercase tracking-wide text-tan"
							>
								Behind the lead
							</div>
							<p class="text-xs leading-relaxed text-bright">
								The current log-odds split by dimension — weight × standardised
								lead, one bar each — signed so that a positive bar helps the
								leader and the bars add up to the whole lead. Dimensions pulling
								the other way are listed separately, under a heading naming the
								leader they work against. A dimension worth less than 0.03 is
								dropped as noise. Money, Food, Iron, Stone and Wood share one
								bar, labelled with their icons.
							</p>
						</section>

						<section>
							<div
								class="mb-1 text-[11px] font-bold uppercase tracking-wide text-tan"
							>
								The swing
							</div>
							<p class="text-xs leading-relaxed text-bright">
								The same split applied to the move since the previous scored
								turn: the exact difference between the two turns' contributions,
								so the bars always add up to the heading's swing, and positive
								is toward whoever gained. A tied dimension contributes nothing;
								a steady lead still drifts a little as the weights shift with
								game progress.
							</p>
						</section>

						<section>
							<div
								class="mb-1 text-[11px] font-bold uppercase tracking-wide text-tan"
							>
								Turn summary
							</div>
							<p class="text-xs leading-relaxed text-bright">
								The save records each side's Military Power every turn, but not
								what changed it, so a loss is read from the drop across the
								window: a side gets a row when its Military Power fell by more
								than 60, or by more than 25 while the other side's also did. The
								rest are the game's logged events for the turns since the
								previous scored point: city founded, wonder activity, law
								adopted, technology discovered, religion founded, theology
								established, succession, national diplomacy and occurrence. A
								turn missing either side's Military Power, Orders or Science is
								not scored, so that window can span several turns. They are
								context, not causes: nothing here is attributed to the swing
								above.
							</p>
						</section>
					</div>
				{:else}
					<Chart option={chartOption} height="280px" onReady={wireChart} />

					<!-- Two tracks with or without a summary, so the template
					     transitions between them (.summary-grid in the styles).
					     The detail card is placed in the second track, so it
					     keeps its place when the first is empty. -->
					<div
						class="summary-grid mt-2 grid lg:grid-rows-[auto] {summary
							? 'grid-rows-[1fr_auto] gap-3 lg:grid-cols-[1fr_2fr]'
							: 'grid-rows-[0fr_auto] gap-0 lg:grid-cols-[0fr_1fr]'}"
						style:--summary-open="{SUMMARY_OPEN_MS}ms"
					>
						{#if summary}
							<!-- Clips the card while its track opens. -->
							<div class="min-w-0 overflow-hidden">
								<div
									class="h-full rounded-md border border-border-subtle p-3"
									style="background-color: rgb(var(--color-surface-sunken));"
								>
									<div
										class={summaryArrival === "opening"
											? "lg:motion-safe:hidden"
											: ""}
										class:summary-text-in={summaryArrival !== "none"}
									>
										<PanelInset>
											<p class="text-sm text-bright">
												{@render summaryText(
													summary.headline,
													curve.points[curve.points.length - 1].turn,
												)}
											</p>
										</PanelInset>
										{#if summary.points.length > 0}
											<div class="mt-2 rounded-lg bg-surface-raised p-2">
												{#each summary.points as point, i (point.start_turn)}
													{@const at = pointIndexAt(point.end_turn)}
													{#if i > 0}
														<!-- Spans the sentence column only: the button's
														     padding, range column and gap, repeated. -->
														<div
															class="my-1.5 flex gap-2 px-1"
															aria-hidden="true"
														>
															<span class="w-20 flex-none"></span>
															<span class="h-px flex-1 bg-tan opacity-30"
															></span>
														</div>
													{/if}
													<button
														type="button"
														onclick={() => (pinned = at)}
														aria-pressed={pinned === at}
														class="flex w-full cursor-pointer items-baseline gap-2 rounded-sm px-1 py-0.5 text-left text-xs leading-normal transition-colors hover:bg-surface-raised-hover"
														style:background-color={pinned === at
															? PINNED_TINT
															: undefined}
													>
														<span
															class="w-20 flex-none font-mono tabular-nums text-tan"
															>T{point.start_turn}–T{point.end_turn}</span
														>
														<span class="text-bright"
															>{@render summaryText(
																point.sentence,
																point.end_turn,
															)}</span
														>
													</button>
												{/each}
											</div>
										{/if}
									</div>
								</div>
							</div>
						{/if}

						<!-- Detail for the hovered / pinned turn -->
						<div
							class="row-start-2 min-w-0 rounded-md border border-border-subtle p-3 lg:col-start-2 lg:row-start-1"
							style="background-color: rgb(var(--color-surface-sunken));"
						>
							<PanelInset class="mb-2">
								<div class="flex items-baseline gap-3 text-sm">
									<b class="text-white">T{pt.turn}</b>
									<span class="font-bold" style="color: {leader.color};"
										>{leader.label} {leadPct}%</span
									>
								</div>
							</PanelInset>

							<div class="flex flex-col gap-3">
								<!-- Key stats -->
								<div class="rounded-lg bg-surface-raised p-2">
									<table class="w-full text-xs">
										<thead>
											<tr class="text-left">
												<th></th>
												<th class="pb-1 font-semibold" style="color: {a.color};"
													>{a.label}</th
												>
												<th class="pb-1 font-semibold" style="color: {b.color};"
													>{b.label}</th
												>
											</tr>
										</thead>
										<tbody>
											{#each STAT_ROWS as row (row.dim)}
												{@const va = pt.sa[row.index]}
												{@const vb = pt.sb[row.index]}
												<tr>
													<td class="py-0.5 pr-2 text-tan"
														>{DIM_NAMES[row.dim]}</td
													>
													<td
														class="py-0.5 pr-2 tabular-nums"
														style={va > vb
															? `color: ${a.color}; font-weight: 700;`
															: ""}>{fmtStat(va, row.dp)}</td
													>
													<td
														class="py-0.5 tabular-nums"
														style={vb > va
															? `color: ${b.color}; font-weight: 700;`
															: ""}>{fmtStat(vb, row.dp)}</td
													>
												</tr>
											{/each}
										</tbody>
									</table>
								</div>

								<!-- Level: what's behind the lead -->
								<div class="rounded-lg bg-surface-raised p-2">
									<div
										class="mb-1 text-[11px] font-bold uppercase tracking-wide text-tan"
									>
										Behind <span style="color: {leader.color};"
											>{leader.label}</span
										>'s
										{leadPct}%
									</div>
									<div style={reserve(maxBarRows)}>
										{@render barRows(
											levelBars.pos,
											levelBars.max,
											leader.color,
											aLeads ? b.color : a.color,
										)}
										{#if levelBars.neg.length > 0}
											<div class="mt-1 text-[10px] italic text-tan">
												against {leader.label}
											</div>
											{@render barRows(
												levelBars.neg,
												levelBars.max,
												leader.color,
												aLeads ? b.color : a.color,
											)}
										{/if}
									</div>
								</div>

								<!-- Change: the swing since the previous point. The first
							     point has none, and its heading and rows stay
							     reserved so the stacked panel keeps its height. -->
								<div class="rounded-lg bg-surface-raised p-2">
									<div
										class="mb-1 text-[11px] font-bold uppercase tracking-wide text-tan"
									>
										{#if changeBars && prev}
											T{prev.turn} → T{pt.turn}:
											<span style="color: {gainer.color};">{gainer.label}</span>
											+{deltaPts} pts
										{:else}&nbsp;{/if}
									</div>
									<div style={reserve(maxBarRows)}>
										{#if changeBars}
											{#if changeBars.pos.length === 0 && changeBars.neg.length === 0}
												<div class="text-xs italic text-tan">
													no dimension moved much
												</div>
											{:else}
												{@render barRows(
													changeBars.pos,
													changeBars.max,
													gainer.color,
													gainerIsA ? b.color : a.color,
												)}
												{@render barRows(
													changeBars.neg,
													changeBars.max,
													gainer.color,
													gainerIsA ? b.color : a.color,
												)}
											{/if}
										{/if}
									</div>
								</div>

								{#if maxSummaryRows > 0}
									<div class="rounded-lg bg-surface-raised p-2">
										<div
											class="mb-1 text-[11px] font-bold uppercase tracking-wide text-tan"
										>
											Turn summary
										</div>
										<div style={reserve(maxSummaryRows)}>
											{#each summaryRows as ev, i (i)}
												<div class="py-0.5 text-xs text-bright">
													<span
														class="mr-1 rounded-sm px-1 text-[9px] uppercase text-tan"
														style="background-color: rgb(var(--color-surface));"
														>{ev.kind}</span
													>{#if ev.who}<b
															style="color: {playerFor(ev.who)?.color ??
																'inherit'};">{ev.who}</b
														>{/if}
													{ev.text.slice(0, 90)}
												</div>
											{/each}
										</div>
									</div>
								{/if}
							</div>
						</div>
					</div>
				{/if}
			</div>
		{/key}
	</div>
</div>

<style>
	/* Crossfade the two sides: both panes share one grid cell so the outgoing
	   and incoming overlap in place — no transform, nothing shifts. Mirrors the
	   tournament page's bracket/standings switch. */
	.view-stack {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
	}

	.view-stack > :global(.view-pane) {
		grid-area: 1 / 1;
		min-width: 0;
	}

	/* The summary's track opening (see "Summary arrival"). A track list
	   interpolates only between lists of the same length, so both states keep
	   two tracks; 0fr holds an empty track shut. Plain fr, because minmax(0,
	   Nfr) does not interpolate: it holds shut to the midpoint and then jumps.

	   While a row opens, the grid is taller than its two tracks, because an fr
	   sum under one leaves part of the height unassigned. align-content: start
	   puts that space below the detail card. The default stretches the card
	   into it, so the card grows and shrinks back while the row opens. */
	.summary-grid {
		align-content: start;
		transition-property: grid-template-columns, grid-template-rows, gap;
		transition-duration: var(--summary-open);
		transition-timing-function: ease-out;
	}

	/* 200ms, the length of the side crossfade above. */
	.summary-text-in {
		animation: summary-text-in 200ms ease-out;
	}

	@keyframes summary-text-in {
		from {
			opacity: 0;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.summary-grid {
			transition: none;
		}

		.summary-text-in {
			animation: none;
		}
	}
</style>
