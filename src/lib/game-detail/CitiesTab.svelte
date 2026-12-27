<script lang="ts">
	import type { CityStatistics } from "$lib/types/CityStatistics";
	import type { PlayerNationEntry } from "$lib/parser/types";
	import { Select } from "bits-ui";
	import { characterName, civilizationName } from "$lib/utils/formatting";
	import SpriteIcon from "./SpriteIcon.svelte";
	import TableToolbar from "./TableToolbar.svelte";
	import SortableTh from "./SortableTh.svelte";
	import PanelInset from "$lib/ui/PanelInset.svelte";
	import NationFilterSelect from "./NationFilterSelect.svelte";
	import {
		type TableState,
		CITY_COLUMNS,
		cityOwner,
		formatCityCell,
		resolveCityRows,
		toggleSort,
	} from "./helpers";
	import { FLAT_TABLE_ROW, FLAT_TABLE_TD } from "$lib/ui/classes";

	let {
		cityStatistics,
		playerNations = [],
		tableState = $bindable<TableState>({
			search: "",
			sortColumn: "owner_nation",
			sortDirection: "asc",
			filters: [],
		}),
		cityVisibleColumns = $bindable<Record<string, boolean>>(
			Object.fromEntries(
				CITY_COLUMNS.map((col) => [col.key, col.defaultVisible]),
			),
		),
	}: {
		cityStatistics: CityStatistics;
		playerNations?: PlayerNationEntry[];
		tableState?: TableState;
		cityVisibleColumns?: Record<string, boolean>;
	} = $props();

	// Augment each city with its resolved founding nation, so the Founder column
	// reads it like any other field. founder_nation is blank when unresolvable.
	const cityRows = $derived(
		resolveCityRows(cityStatistics.cities, playerNations),
	);

	// Get visible columns in order
	const visibleCityColumns = $derived(
		CITY_COLUMNS.filter((col) => cityVisibleColumns[col.key]),
	);

	// Convert visibility Record to array of selected keys for Select component
	const selectedColumnKeys = $derived(
		Object.entries(cityVisibleColumns)
			.filter(([, visible]) => visible)
			.map(([key]) => key),
	);

	function handleColumnVisibilityChange(keys: string[]) {
		for (const col of CITY_COLUMNS) {
			cityVisibleColumns[col.key] = keys.includes(col.key);
		}
	}

	// The holders to offer in the filter dropdown: every nation that holds a
	// city, plus every tribe that does — a tribe-held city was dropping out of
	// the list, and so out of every filtered view.
	const uniqueCityNations = $derived(
		[
			...new Set(
				cityStatistics.cities.map(
					(city) => cityOwner(city.owner_nation, city.tribe).civilization,
				),
			),
		].sort(),
	);

	// Parse selected city filters (holder only)
	const selectedCityNations = $derived(
		tableState.filters
			.filter((f) => f.startsWith("nation:"))
			.map((f) => f.replace("nation:", "")),
	);

	// Filtered and sorted cities
	const filteredSortedCities = $derived.by(() => {
		let cities = cityRows;

		if (selectedCityNations.length > 0) {
			cities = cities.filter((city) =>
				selectedCityNations.includes(
					cityOwner(city.owner_nation, city.tribe).civilization,
				),
			);
		}

		if (tableState.search) {
			const term = tableState.search.toLowerCase();
			// Holder and governor match the label the column shows, not the enum
			// behind it — "Hatti", "Danes" and "Muwattalli" are what a reader can
			// type.
			cities = cities.filter((city) => {
				const owner = cityOwner(city.owner_nation, city.tribe);
				return (
					city.city_name.toLowerCase().includes(term) ||
					owner.label.toLowerCase().includes(term) ||
					(city.family?.toLowerCase().includes(term) ?? false) ||
					(city.governor_name != null &&
						characterName(city.governor_name).toLowerCase().includes(term))
				);
			});
		}

		const column = CITY_COLUMNS.find(
			(col) => col.key === tableState.sortColumn,
		);
		if (column) {
			cities = [...cities].sort((a, b) => {
				const aVal = column.sortValue
					? column.sortValue(a)
					: column.getValue(a);
				const bVal = column.sortValue
					? column.sortValue(b)
					: column.getValue(b);

				if (aVal == null && bVal == null) return 0;
				if (aVal == null) return 1;
				if (bVal == null) return -1;

				let cmp: number;
				if (typeof aVal === "string" && typeof bVal === "string") {
					cmp = aVal.localeCompare(bVal);
				} else {
					cmp = (aVal as number) - (bVal as number);
				}

				return tableState.sortDirection === "asc" ? cmp : -cmp;
			});
		}

		return cities;
	});
	const onSort = (column: string): void => toggleSort(tableState, column);
</script>

{#if cityStatistics.cities.length === 0}
	<p class="p-8 text-center italic text-tan">No cities found</p>
{:else}
	<div class="rounded-lg bg-surface p-3">
		<TableToolbar
			bind:search={tableState.search}
			count={`${filteredSortedCities.length} / ${cityStatistics.cities.length} cities`}
			chips={selectedCityNations.map((n) => civilizationName(n))}
		>
			{#snippet filters()}
				<NationFilterSelect
					nations={uniqueCityNations}
					bind:value={tableState.filters}
				/>

				<!-- Column visibility (Cities-specific) -->
				<Select.Root
					type="multiple"
					value={selectedColumnKeys}
					onValueChange={handleColumnVisibilityChange}
				>
					<Select.Trigger
						class="flex w-full cursor-pointer items-center justify-between rounded border border-black bg-surface-raised px-2 py-1.5 text-xs text-tan"
					>
						<span class="truncate">Columns</span>
						<span class="ml-2 text-tan opacity-60">▼</span>
					</Select.Trigger>
					<Select.Portal>
						<Select.Content
							class="z-50 max-h-80 overflow-y-auto rounded bg-surface-sunken shadow-lg"
						>
							<Select.Viewport>
								{#each CITY_COLUMNS as column (column.key)}
									<Select.Item
										value={column.key}
										label={column.label}
										class="flex cursor-pointer items-center justify-between px-3 py-2 text-sm text-tan hover:bg-surface-raised data-[highlighted]:bg-surface-raised"
									>
										{#snippet children({ selected })}
											<span>{column.label}</span>
											{#if selected}
												<span class="font-bold text-orange">✓</span>
											{/if}
										{/snippet}
									</Select.Item>
								{/each}
							</Select.Viewport>
						</Select.Content>
					</Select.Portal>
				</Select.Root>
			{/snippet}
		</TableToolbar>

		<PanelInset class="overflow-x-auto">
			<table class="w-full">
				<thead>
					<tr>
						{#each visibleCityColumns as column (column.key)}
							<SortableTh
								label={column.label}
								column={column.key}
								sort={tableState}
								{onSort}
							/>
						{/each}
					</tr>
				</thead>
				<tbody>
					{#each filteredSortedCities as city (city.city_id)}
						{@const owner = cityOwner(city.owner_nation, city.tribe)}
						<tr class={FLAT_TABLE_ROW}>
							{#each visibleCityColumns as column (column.key)}
								{@const iconValue = column.iconCategory
									? column.iconValue
										? column.iconValue(city)
										: column.getValue(city)
									: null}
								<td
									class="{FLAT_TABLE_TD} {column.key === 'city_name'
										? 'font-bold'
										: ''} whitespace-nowrap"
									style={column.key === "owner_nation"
										? `color: ${owner.color}`
										: undefined}
								>
									{#if column.iconCategory}
										<span class="inline-flex items-center gap-1.5">
											{#if iconValue != null}
												<SpriteIcon
													category={column.iconCategory}
													value={String(iconValue)}
													size={16}
													alt=""
												/>
											{/if}
											{formatCityCell(column, city)}
										</span>
									{:else}
										{formatCityCell(column, city)}
									{/if}
								</td>
							{/each}
						</tr>
					{:else}
						<tr>
							<td
								colspan={visibleCityColumns.length}
								class="p-8 text-center italic text-tan"
							>
								No cities match search
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</PanelInset>
	</div>
{/if}
