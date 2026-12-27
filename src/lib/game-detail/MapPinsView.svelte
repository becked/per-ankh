<script lang="ts">
	// Map Pins — one of the Events tab's two list views, holding every pin the
	// save still carried at its final turn. "Map Pin" is the game's own name for
	// the system (`TEXT_UI_PLACE_MAP_PIN`); a Note is text its author typed, an
	// Improvement pin names what they meant to build.
	//
	// A view of the Events tab rather than a tab of its own because a pin is the
	// same row shape the log already renders: a turn, a seat, a line of text. It
	// is a view BESIDE the log rather than more rows in it: a pin's turn is a
	// FLOOR on when it was on the map (see PIN_REMOVAL_NOTE) while the log is a
	// complete record, and no one column header can label both honestly.
	//
	// EventsTab offers this view only where the Map Pins entry in tab-blocks.ts
	// shows, so a game with no pins is never switched to one. That leaves one
	// empty state here, pins nothing can place — `resolveMapPins` answers null
	// without `map_width`, and drops a pin whose tile the snapshot has no row
	// for. Both are rare (all 116 saves in `test-data/saves/` carry root
	// `@_MapWidth`), and neither is a seat the viewer isn't shown.
	//
	// The whole game, never the map's selected turn: the analyst and map views
	// render a tab the same way (#269), and the analyst view has no turn to
	// read.
	import type { FullGameData } from "$lib/parser/types";
	import { PING_TYPES } from "$lib/generated/ping-types";
	import SpriteIcon from "./SpriteIcon.svelte";
	import TableToolbar from "./TableToolbar.svelte";
	import PlayerLabel from "./PlayerLabel.svelte";
	import SortableTh from "./SortableTh.svelte";
	import Panel from "$lib/ui/Panel.svelte";
	import PanelInset from "$lib/ui/PanelInset.svelte";
	import TableFilterSelect from "./TableFilterSelect.svelte";
	import { PIN_REMOVAL_NOTE, resolveMapPins, type MapPin } from "./map-pins";
	import { type TableState, type DetailPlayer, toggleSort } from "./helpers";
	import { FLAT_TABLE_ROW, FLAT_TABLE_TD } from "$lib/ui/classes";

	let {
		title,
		game,
		players,
		tableState = $bindable<TableState>({
			search: "",
			sortColumn: "turn",
			sortDirection: "desc",
			filters: [],
		}),
	}: {
		title: string;
		game: Pick<FullGameData, "pings" | "map_tiles" | "game_details">;
		players: DetailPlayer[];
		tableState?: TableState;
	} = $props();

	// Null on a blob whose pins can't be placed; the empty array it becomes is
	// what the note below renders.
	const pins = $derived<MapPin[]>(resolveMapPins(game, players) ?? []);

	const playerById = $derived(new Map(players.map((p) => [p.playerId, p])));

	// The seats that dropped a pin, and the kinds they used — the filter's
	// options, so neither offers a row the table can't show. Kind order is
	// `ping.xml`'s, which is the order the game's own picker lists them in.
	const pinPlayerIds = $derived(new Set(pins.map((p) => p.playerXmlId)));
	const filterablePlayers = $derived(
		players.filter((p) => pinPlayerIds.has(p.playerId)),
	);
	const pinTypes = $derived(new Set(pins.map((p) => p.pingType)));
	const filterableKinds = $derived(
		PING_TYPES.filter((t) => pinTypes.has(t.type)),
	);

	const filterGroups = $derived([
		{
			heading: "Players",
			options: filterablePlayers.map((p) => ({
				value: `player:${p.playerId}`,
				label: p.label,
			})),
		},
		{
			heading: "Kinds",
			options: filterableKinds.map((kind) => ({
				value: `kind:${kind.type}`,
				label: kind.name,
			})),
		},
	]);

	const selectedPlayerIds = $derived(
		tableState.filters
			.filter((f) => f.startsWith("player:"))
			.map((f) => Number(f.replace("player:", ""))),
	);
	const selectedKinds = $derived(
		tableState.filters
			.filter((f) => f.startsWith("kind:"))
			.map((f) => f.replace("kind:", "")),
	);

	const filteredPins = $derived.by(() => {
		const rows = pins.filter((pin) => {
			if (tableState.search) {
				const term = tableState.search.toLowerCase();
				const matches =
					pin.text.toLowerCase().includes(term) ||
					pin.kindName.toLowerCase().includes(term) ||
					pin.ownerLabel.toLowerCase().includes(term);
				if (!matches) return false;
			}
			if (
				selectedPlayerIds.length > 0 &&
				!selectedPlayerIds.includes(pin.playerXmlId)
			) {
				return false;
			}
			if (selectedKinds.length > 0 && !selectedKinds.includes(pin.pingType)) {
				return false;
			}
			return true;
		});

		return [...rows].sort((a, b) => {
			// The one column with two keys: y, then x, so the tile sort reads the
			// way the map does. x and y come off the same tile, so a pin on no tile
			// has neither and sorts last whichever way the column points.
			if (tableState.sortColumn === "tile") {
				const { x: ax, y: ay } = a;
				const { x: bx, y: by } = b;
				if (ax === null || ay === null) return bx === null ? 0 : 1;
				if (bx === null || by === null) return -1;
				const tileCmp = ay - by || ax - bx;
				return tableState.sortDirection === "asc" ? tileCmp : -tileCmp;
			}

			// Every other column is one non-null key off the pin.
			let aVal: string | number;
			let bVal: string | number;

			switch (tableState.sortColumn) {
				case "kind":
					aVal = a.kindName;
					bVal = b.kindName;
					break;
				case "player":
					aVal = a.ownerLabel;
					bVal = b.ownerLabel;
					break;
				case "note":
					aVal = a.text;
					bVal = b.text;
					break;
				case "turn":
				default:
					aVal = a.turn;
					bVal = b.turn;
			}

			const cmp =
				typeof aVal === "string" && typeof bVal === "string"
					? aVal.localeCompare(bVal)
					: (aVal as number) - (bVal as number);

			return tableState.sortDirection === "asc" ? cmp : -cmp;
		});
	});
	const onSort = (column: string): void => toggleSort(tableState, column);
</script>

{#snippet owner(pin: MapPin)}
	{@const player = playerById.get(pin.playerXmlId)}
	{#if player}
		<PlayerLabel {player} />
	{:else}
		<span style="color: {pin.ownerColor};">{pin.ownerLabel}</span>
	{/if}
{/snippet}

{#if pins.length === 0}
	<p class="italic text-tan">
		No map data available for this game, so its pins can't be placed.
	</p>
{:else}
	<Panel {title}>
		<TableToolbar
			bind:search={tableState.search}
			count={`${filteredPins.length} / ${pins.length} pins`}
			chips={tableState.filters.map((f) =>
				f.startsWith("kind:")
					? (PING_TYPES.find((t) => t.type === f.replace("kind:", ""))?.name ??
						"")
					: (playerById.get(Number(f.replace("player:", "")))?.label ?? ""),
			)}
		>
			{#snippet filters()}
				<TableFilterSelect
					groups={filterGroups}
					bind:value={tableState.filters}
				/>
			{/snippet}
		</TableToolbar>

		<PanelInset class="overflow-x-auto">
			<table class="w-full">
				<thead>
					<tr>
						<SortableTh
							label="Turn"
							column="turn"
							sort={tableState}
							{onSort}
							title={PIN_REMOVAL_NOTE}
						/>
						<SortableTh label="Kind" column="kind" sort={tableState} {onSort} />
						<SortableTh
							label="Player"
							column="player"
							sort={tableState}
							{onSort}
						/>
						<SortableTh label="Tile" column="tile" sort={tableState} {onSort} />
						<SortableTh label="Note" column="note" sort={tableState} {onSort} />
					</tr>
				</thead>
				<tbody>
					{#each filteredPins as pin (pin.key)}
						<tr class={FLAT_TABLE_ROW}>
							<td
								class="{FLAT_TABLE_TD} whitespace-nowrap tabular-nums"
								title={PIN_REMOVAL_NOTE}>{pin.turn}</td
							>
							<td class={FLAT_TABLE_TD}>
								<span class="inline-flex items-center gap-2">
									<!-- Fixed-size slot whether or not the glyph resolves:
												     SpriteIcon renders nothing when the sprite is
												     missing, and a note has none at all, so the column
												     would otherwise unalign (the BuildComparison
												     idiom). -->
									<span class="flex w-4 flex-none justify-center">
										{#if pin.improvementSprite}
											<SpriteIcon
												category="improvements"
												value={pin.improvementSprite}
												size={16}
												alt={pin.kindName}
											/>
										{/if}
									</span>
									<span class="whitespace-nowrap">{pin.kindName}</span>
								</span>
							</td>
							<td class="{FLAT_TABLE_TD} whitespace-nowrap"
								>{@render owner(pin)}</td
							>
							<td
								class="{FLAT_TABLE_TD} whitespace-nowrap tabular-nums"
								title={pin.x === null ? "This pin names no tile." : undefined}
								>{pin.x === null ? "—" : `${pin.x}, ${pin.y}`}</td
							>
							<td
								class="{FLAT_TABLE_TD} whitespace-pre-line"
								class:italic={pin.isFallback}
								class:text-gray-400={pin.isFallback}>{pin.text}</td
							>
						</tr>
					{:else}
						<tr>
							<td colspan="5" class="p-8 text-center italic text-tan">
								No pins match filters
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</PanelInset>
	</Panel>
{/if}
