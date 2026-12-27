<script lang="ts">
	// A flat table's column header that sorts by its column when pressed.
	import { FLAT_TABLE_TH } from "$lib/ui/classes";
	import type { TableState } from "./helpers";

	let {
		label,
		column,
		sort,
		onSort,
		title,
	}: {
		label: string;
		column: string;
		sort: Pick<TableState, "sortColumn" | "sortDirection">;
		// eslint-disable-next-line no-unused-vars -- callback type signature
		onSort: (column: string) => void;
		title?: string;
	} = $props();

	const active = $derived(sort.sortColumn === column);
</script>

<th
	class={FLAT_TABLE_TH}
	{title}
	aria-sort={active
		? sort.sortDirection === "asc"
			? "ascending"
			: "descending"
		: undefined}
>
	<button
		type="button"
		class="inline-flex cursor-pointer select-none items-center gap-1 whitespace-nowrap transition-colors hover:text-orange"
		onclick={() => onSort(column)}
	>
		{label}
		{#if active}
			<span class="text-orange">{sort.sortDirection === "asc" ? "↑" : "↓"}</span
			>
		{/if}
	</button>
</th>
