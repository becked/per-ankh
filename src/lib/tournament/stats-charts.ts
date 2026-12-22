// Tournament-native (Plane A) chart option builders. These consume the
// competition response shape (standings + caster leaderboard), not a
// ChartBundle — no save-content, so they live with the tournament UI code
// rather than in $lib/stats. They render through the shared ChartContainer,
// reusing the chart theme + grid helpers.

import type { ChartOption } from "$lib/echarts";
import {
	CHART_THEME,
	getNationChartColor,
	getSeriesColor,
	tooltipHeading,
} from "$lib/config";
import { toRgba } from "$lib/utils/color";
import {
	BAR_WIDTH,
	COMMON_GRID,
	crestAxisLabel,
	fmtNation,
} from "$lib/stats/charts/helpers";
import {
	escapeHtml,
	formatInteger,
	formatRecord,
	formatShortDate,
	zonedDayKey,
} from "$lib/utils/formatting";
import type {
	CasterCast,
	CasterLeaderboardEntry,
	PlayerPicksEntry,
	TournamentMatch,
} from "$lib/api-cloud";
import { matchupDisplayLabel } from "./match-occupant";
import { scheduledParts } from "./parts";
import { scheduledDayKey, type ScheduleZone } from "./schedule";

// Fields the standings chart reads — the common subset of CombinedQualifier
// (the cross-division ranking) and SlotStanding (per-division), so either
// source feeds the same option.
interface StandingRow {
	slot_id: string;
	wins: number;
	losses: number;
	status: "active" | "advanced" | "eliminated";
	withdrawn: boolean;
	buchholz_cut1: number;
	opponents_buchholz: number;
	cumulative: number;
	h2h: number;
	display_name: string | null;
}

const STATUS_LABEL: Record<StandingRow["status"], string> = {
	active: "Active",
	advanced: "Advanced",
	eliminated: "Eliminated",
};

// Label gutter (px) reserved left of the plot for the avatar + name labels:
// the grid starts at LABEL_GUTTER, labels left-align 8px in from the container
// edge, and names truncate to what fits before the plot starts (the full name
// is in the tooltip). Wider than the nation chart's 140 — usernames run longer
// than nation names.
const LABEL_GUTTER = 180;
const CATEGORY_AXIS_LABEL = {
	width: LABEL_GUTTER - 20,
	overflow: "truncate" as const,
};

// Avatar box size (CSS px) in the axis labels — 20px circle + 14px name,
// matching the nation win-rate chart's crest labels so the page's charts read
// consistently. The page's avatar loader rasterizes at this size.
export const AVATAR_LABEL_SIZE = 20;

// Participant rows are keyed on the category axis under positional sentinels
// ("p0", "p1", …) rather than display names: crestAxisLabel derives rich-text
// style keys from the axis values, and usernames are unsafe there (rich-tag
// delimiters, case-folding collisions). The resolvers map a key back to its
// row; tooltips are unaffected (they read dataIndex).
const rowKey = (i: number) => `p${i}`;
const rowIndex = (key: string) => Number(key.slice(1));

// Category axisLabel rendering each row as its circular avatar + name — the
// crest idiom pointed at pre-rasterized avatar images (aligned to the rows;
// undefined while the page is still loading them, which renders name-only).
function avatarAxisLabel(
	keys: string[],
	labels: string[],
	avatarImages: (string | undefined)[] | undefined,
) {
	return {
		...crestAxisLabel(
			keys,
			(k) => avatarImages?.[rowIndex(k)],
			(k) => labels[rowIndex(k)] ?? "",
			LABEL_GUTTER - 8,
			AVATAR_LABEL_SIZE,
			14,
		),
		...CATEGORY_AXIS_LABEL,
	};
}

// Standings visualization — a horizontal stacked Wins|Losses bar per player,
// ranked (rank 1 at top). Bar length = games played; the split shows the
// record, and the tooltip carries status + the tiebreak breakdown. Each player
// gets a distinct palette color: the win segment is the full color, the loss
// segment a muted (translucent) version of it. The caller selects, orders, and
// filters the rows (combined cross-division ranking vs. per-division preview)
// and preloads `avatarImages` (loadCircularAvatars, aligned to the rows).
//
// Colors come from SERIES_COLORS, not the warm CHART_COLORS ramp: this is a
// row-per-person chart, so the palette's job is to keep the rows apart. A
// division outruns any palette and wraps regardless, but eight colors reach
// further than six before repeating, and the wrap lands on a contrasting hue
// rather than on a near-twin of the row above.
export function standingsOption(
	rows: StandingRow[],
	avatarImages?: (string | undefined)[],
): ChartOption {
	// Same unclaimed-slot fallback as the overview standings table.
	const labels = rows.map(
		(r) => r.display_name ?? `slot ${r.slot_id.slice(0, 6)}`,
	);
	const keys = rows.map((_, i) => rowKey(i));
	return {
		...CHART_THEME,
		tooltip: {
			...CHART_THEME.tooltip,
			axisPointer: { type: "shadow" },
			formatter: (params: unknown) => {
				const p = (params as { dataIndex: number }[])[0];
				const row = rows[p.dataIndex];
				if (!row) return "";
				const status = STATUS_LABEL[row.status] ?? row.status;
				const withdrawn = row.withdrawn ? " · withdrawn" : "";
				return (
					tooltipHeading(labels[p.dataIndex]) +
					`Status: ${status}${withdrawn}<br/>` +
					`Record: ${formatRecord(row.wins, row.losses)}<br/>` +
					`Buchholz: ${formatInteger(row.buchholz_cut1)} · Opponents Strength: ${formatInteger(row.opponents_buchholz)}<br/>` +
					`Cumulative: ${formatInteger(row.cumulative)} · H2H: ${formatInteger(row.h2h)}`
				);
			},
		},
		grid: { ...COMMON_GRID, left: LABEL_GUTTER },
		xAxis: { type: "value", minInterval: 1 },
		yAxis: {
			type: "category",
			inverse: true,
			data: keys,
			axisLabel: avatarAxisLabel(keys, labels, avatarImages),
		},
		series: [
			{
				name: "Wins",
				type: "bar",
				stack: "outcome",
				barWidth: BAR_WIDTH,
				data: rows.map((r, i) => ({
					value: r.wins,
					itemStyle: { color: getSeriesColor(i) },
				})),
			},
			{
				name: "Losses",
				type: "bar",
				stack: "outcome",
				barWidth: BAR_WIDTH,
				data: rows.map((r, i) => ({
					value: r.losses,
					itemStyle: { color: toRgba(getSeriesColor(i), 0.35) },
				})),
			},
		],
	};
}

// Caster leaderboard — horizontal bar of part-appearances per caster (sittings
// that have started; the server leaves bookings out), most active at top. The
// list arrives pre-sorted descending from the server; each caster gets a
// distinct SERIES_COLORS entry, the same row-per-person palette the standings
// bars use. The caller preloads `avatarImages`
// (loadCircularAvatars, aligned to the leaderboard).
export function casterLeaderboardOption(
	leaderboard: CasterLeaderboardEntry[],
	avatarImages?: (string | undefined)[],
): ChartOption {
	const labels = leaderboard.map((c) => c.display_name ?? c.name ?? "Unknown");
	const keys = leaderboard.map((_, i) => rowKey(i));
	return {
		...CHART_THEME,
		tooltip: {
			...CHART_THEME.tooltip,
			axisPointer: { type: "shadow" },
			formatter: (params: unknown) => {
				const p = (params as { dataIndex: number; value: number }[])[0];
				return (
					tooltipHeading(labels[p.dataIndex]) +
					`Appearances: ${formatInteger(p.value)}`
				);
			},
		},
		grid: { ...COMMON_GRID, left: LABEL_GUTTER },
		xAxis: { type: "value", minInterval: 1 },
		yAxis: {
			type: "category",
			inverse: true,
			data: keys,
			axisLabel: avatarAxisLabel(keys, labels, avatarImages),
		},
		series: [
			{
				type: "bar",
				barWidth: BAR_WIDTH,
				data: leaderboard.map((c, i) => ({
					value: c.appearances,
					itemStyle: { color: getSeriesColor(i) },
				})),
			},
		],
	};
}

const DAY_MS = 86_400_000;

// The Sunday that opens `day`'s week, matching the matches calendar's columns.
// Both are "YYYY-MM-DD" keys already on the chosen zone's calendar, so this is
// plain UTC date arithmetic with no offset or DST shift left to apply.
function weekKey(day: string): string {
	const d = new Date(`${day}T00:00:00Z`);
	return new Date(d.getTime() - d.getUTCDay() * DAY_MS)
		.toISOString()
		.slice(0, 10);
}

// Every week from `first` to `last`, both included, as week keys.
function weekKeysBetween(first: string, last: string): string[] {
	const keys: string[] = [];
	for (let t = Date.parse(`${first}T00:00:00Z`); ; t += 7 * DAY_MS) {
		const key = new Date(t).toISOString().slice(0, 10);
		keys.push(key);
		if (key >= last) return keys;
	}
}

// A day key as the short "Sep 4" label. The key is already the day on the
// page's clock, so it is formatted on UTC to print that same date back.
function dayLabel(key: string): string {
	return formatShortDate(`${key}T00:00:00Z`, "UTC") ?? key;
}

const HEATMAP_CELL_GAP = 3;
const HEATMAP_EMPTY_COLOR = toRgba(CHART_THEME.textStyle.color, 0.04);

// The fill for a week with `count` casts. The busiest week on the chart is the
// full color. One cast keeps enough alpha to stand apart from an empty week.
function heatmapColor(count: number, max: number): string {
	if (count === 0) return HEATMAP_EMPTY_COLOR;
	const share = max > 1 ? (count - 1) / (max - 1) : 1;
	return toRgba(getSeriesColor(0), 0.3 + 0.7 * share);
}

// Casts by week — a heatmap with one row per caster and one cell per week, from
// the first week anyone cast through this one, shaded by the casts in it. The
// rows are the leaderboard's, in its order and with its avatar labels. They
// share one color so that a shade means the same count on every row. Days are
// read on the page's UTC/local clock (a 23:00 UTC cast is the next day for a
// viewer east of UTC), and `now` decides which week is this one. The tooltip
// lists the week's casts by day, each match named from `matches` (the layout's
// full match list) by the same "A v B" the matches calendar shows, with its
// part number when the match is split.
export function casterCastsByWeekOption(
	casters: CasterLeaderboardEntry[],
	avatarImages: (string | undefined)[] | undefined,
	matches: TournamentMatch[],
	slotLabels: Record<string, string | null | undefined>,
	zone: ScheduleZone,
	now: number,
): ChartOption {
	const labels = casters.map((c) => c.display_name ?? c.name ?? "Unknown");
	const keys = casters.map((_, i) => rowKey(i));
	const matchById = new Map(matches.map((m) => [m.match_id, m]));
	// A cast carries no part id, so its part is found by match and start time.
	const sittingKey = (matchId: string, scheduledAt: string | null) =>
		`${matchId}:${scheduledAt}`;
	const partTags = new Map(
		scheduledParts(matches)
			.filter((np) => np.split)
			.map((np) => [
				sittingKey(np.match.match_id, np.part.scheduled_at),
				` (Part ${np.partNumber})`,
			]),
	);
	const castLabel = (cast: CasterCast): string => {
		const m = matchById.get(cast.match_id);
		if (!m) return "Unknown match";
		const versus = matchupDisplayLabel(m, slotLabels);
		const partTag =
			partTags.get(sittingKey(cast.match_id, cast.scheduled_at)) ?? "";
		return m.match_number != null
			? `Match ${m.match_number}${partTag}: ${versus}`
			: `${versus}${partTag}`;
	};

	// Each caster's casts by week, in cast order (casts arrive oldest first).
	type DatedCast = { day: string; cast: CasterCast };
	const castsByWeek = casters.map((c) => {
		const byWeek = new Map<string, DatedCast[]>();
		for (const cast of c.casts) {
			const day = scheduledDayKey(cast.scheduled_at, zone);
			if (day == null) continue;
			const week = weekKey(day);
			byWeek.set(week, [...(byWeek.get(week) ?? []), { day, cast }]);
		}
		return byWeek;
	});
	const castWeeks = castsByWeek.flatMap((byWeek) => [...byWeek.keys()]).sort();
	const thisWeek = weekKey(zonedDayKey(new Date(now), zone));
	// The server counts casts up to its own clock, so when the viewer's clock
	// runs behind it a cast can fall in a week past this one. The axis runs to
	// that week rather than drop the cast.
	const lastWeek = castWeeks[castWeeks.length - 1] ?? thisWeek;
	const weeks = weekKeysBetween(
		castWeeks[0] ?? thisWeek,
		lastWeek > thisWeek ? lastWeek : thisWeek,
	);
	const cells = castsByWeek.flatMap((byWeek, row) =>
		weeks.map((week) => ({ row, week, casts: byWeek.get(week) ?? [] })),
	);
	const maxCasts = Math.max(0, ...cells.map((c) => c.casts.length));

	return {
		...CHART_THEME,
		tooltip: {
			...CHART_THEME.tooltip,
			trigger: "item",
			formatter: (params: unknown) => {
				const cell = cells[(params as { dataIndex: number }).dataIndex];
				if (!cell || cell.casts.length === 0) return "";
				const lines = cell.casts.map(
					(c) => `${dayLabel(c.day)} · ${castLabel(c.cast)}`,
				);
				return (
					tooltipHeading(labels[cell.row]) + lines.map(escapeHtml).join("<br/>")
				);
			},
		},
		grid: { ...COMMON_GRID, left: LABEL_GUTTER },
		xAxis: {
			type: "category",
			data: weeks,
			axisLine: { show: false },
			axisTick: { show: false },
			axisLabel: { formatter: dayLabel },
		},
		yAxis: {
			type: "category",
			inverse: true,
			data: keys,
			axisLine: { show: false },
			axisTick: { show: false },
			axisLabel: avatarAxisLabel(keys, labels, avatarImages),
		},
		series: [
			{
				type: "custom",
				data: cells.map((c) => [c.week, keys[c.row]]),
				renderItem: (params, api) => {
					const [x, y] = api.coord([api.value(0), api.value(1)]);
					const [weekWidth, rowHeight] = api.size?.([1, 1]) as number[];
					// A phone leaves a week only a few pixels, so the gap gives way
					// before the cell does.
					const width = weekWidth - Math.min(HEATMAP_CELL_GAP, weekWidth / 4);
					const height = rowHeight - HEATMAP_CELL_GAP;
					return {
						type: "rect",
						shape: {
							x: x - width / 2,
							y: y - height / 2,
							width,
							height,
							r: 2,
						},
						style: {
							fill: heatmapColor(
								cells[params.dataIndex].casts.length,
								maxCasts,
							),
						},
					};
				},
			},
		],
	};
}

// Per-player nation picks — one horizontal stacked bar per participant, each
// segment a civ they've fielded (segment width = games with it), civ-colored.
// Rows arrive pre-ordered (standings rank) from the server; the caller preloads
// `avatarImages` (loadCircularAvatars, aligned to the rows). Flat segments — the
// win/loss split lives in the tooltip, not a second visual axis. One ECharts
// series per distinct nation (stacked), so a player's row is the sum of their
// segments; nations a player never fielded contribute a zero-width segment.
export function playerPicksOption(
	players: PlayerPicksEntry[],
	avatarImages?: (string | undefined)[],
): ChartOption {
	const labels = players.map((p) => p.display_name ?? p.name ?? "Unknown");
	const keys = players.map((_, i) => rowKey(i));
	// Union of nations across all players, ordered by total games fielded so
	// segment colors are assigned deterministically (dominant civs first).
	const nationTotals = new Map<string, number>();
	for (const p of players) {
		for (const pk of p.picks) {
			nationTotals.set(
				pk.nation,
				(nationTotals.get(pk.nation) ?? 0) + pk.games,
			);
		}
	}
	const nations = [...nationTotals.entries()]
		.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
		.map(([n]) => n);
	return {
		...CHART_THEME,
		tooltip: {
			...CHART_THEME.tooltip,
			axisPointer: { type: "shadow" },
			formatter: (params: unknown) => {
				const p = (params as { dataIndex: number }[])[0];
				const row = players[p.dataIndex];
				if (!row) return "";
				const lines = row.picks.map(
					(pk) =>
						`${fmtNation(pk.nation)}: ${formatInteger(pk.games)} game${pk.games === 1 ? "" : "s"} (${formatRecord(pk.wins, pk.games - pk.wins)})`,
				);
				return (
					tooltipHeading(labels[p.dataIndex]) +
					[
						`Record: ${formatRecord(row.total_wins, row.total_games - row.total_wins)}`,
						...lines,
					]
						.map(escapeHtml)
						.join("<br/>")
				);
			},
		},
		grid: { ...COMMON_GRID, left: LABEL_GUTTER },
		xAxis: { type: "value", minInterval: 1 },
		yAxis: {
			type: "category",
			inverse: true,
			data: keys,
			axisLabel: avatarAxisLabel(keys, labels, avatarImages),
		},
		series: nations.map((nation, ni) => ({
			name: fmtNation(nation),
			type: "bar" as const,
			stack: "picks",
			barWidth: BAR_WIDTH,
			data: players.map(
				(p) => p.picks.find((pk) => pk.nation === nation)?.games ?? 0,
			),
			itemStyle: { color: getNationChartColor(nation, ni) },
		})),
	};
}
