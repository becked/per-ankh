<script lang="ts">
	// A list of (column, comparison, values) rows and the button that adds one.
	// The builder's filters and its share conditions are both one of these.
	//
	// Every edit hands the caller a whole new list, because the builder's draft
	// is a plain object and not a `$state` proxy.

	import Combobox from "$lib/ui/Combobox.svelte";
	import PanelInset from "$lib/ui/PanelInset.svelte";
	import Select from "$lib/ui/Select.svelte";
	import { COMPACT_BTN, INPUT_CLASS } from "$lib/ui/classes";
	import type { SelectOption } from "$lib/ui/types";
	import {
		isRangeOp,
		opLabel,
		recentCutoff,
		RECENT_WINDOW_MONTHS,
		type DraftFilter,
	} from "./selection";
	import ValueIcon from "./ValueIcon.svelte";
	import { vocabularyFor } from "./vocabularies";
	import type {
		CatalogFilter,
		CatalogSource,
		FilterOp,
		QueryCatalog,
	} from "./types";

	let {
		label,
		noun,
		filters,
		source,
		catalog,
		onChange,
	}: {
		// The box's heading.
		label: string;
		// What one row is called, on the button that adds one and to a screen
		// reader.
		noun: string;
		filters: DraftFilter[];
		source: CatalogSource;
		catalog: QueryCatalog;
		// eslint-disable-next-line no-unused-vars -- parameter in callback signature
		onChange: (next: DraftFilter[]) => void;
	} = $props();

	function patchFilter(index: number, next: DraftFilter): void {
		onChange(filters.map((f, i) => (i === index ? next : f)));
	}

	// A (key, operator) pair already in the list is offered only in its own
	// row. Two `in` filters on one column compile to `col IN (A) AND col IN
	// (B)`, which matches nothing, and the Worker refuses the repeated pair
	// outright — so the builder can't compose one. The exclusion is by pair
	// rather than by key because a range is two rows on one column: `gte` and
	// `lte` on `total_turns` is how a window is asked for.
	const opsTakenElsewhere = (key: string, atIndex: number): string[] =>
		filters.filter((f, i) => i !== atIndex && f.key === key).map((f) => f.op);

	// The operators a column is offered with. A date bound is a window, and a
	// window is a lower bound, so `lte` has no control left to set it with and
	// is not offered. That also keeps `played` out of the column picker once
	// its one row exists, rather than leaving a free operator for a second row
	// the Worker would refuse.
	const opsFor = (spec: CatalogFilter): readonly FilterOp[] =>
		spec.type === "date" ? spec.ops.filter((o) => o === "gte") : spec.ops;

	const freeOp = (
		spec: CatalogFilter,
		atIndex: number,
	): FilterOp | undefined => {
		const taken = opsTakenElsewhere(spec.key, atIndex);
		return opsFor(spec).find((o) => !taken.includes(o));
	};

	const filterOptions = (atIndex: number): SelectOption[] =>
		source.filters
			.filter((f) => freeOp(f, atIndex) !== undefined)
			.map((f) => ({ value: f.key, label: f.label }));

	const opOptions = (filter: DraftFilter, atIndex: number): SelectOption[] => {
		const spec = specFor(filter);
		if (!spec) return [];
		const taken = opsTakenElsewhere(filter.key, atIndex);
		return opsFor(spec)
			.filter((o) => o === filter.op || !taken.includes(o))
			.map((o) => ({ value: o, label: opLabel(o, spec.type) }));
	};

	// Whether any (key, operator) pair is left to add, the way the grouping
	// button checks for a column it hasn't used.
	const canAddFilter = $derived(
		source.filters.some((f) => freeOp(f, -1) !== undefined),
	);

	function specFor(filter: DraftFilter): CatalogFilter | null {
		return source.filters.find((f) => f.key === filter.key) ?? null;
	}

	function addFilter(): void {
		for (const spec of source.filters) {
			const op = freeOp(spec, -1);
			if (op === undefined) continue;
			onChange([...filters, { key: spec.key, op, values: [] }]);
			return;
		}
	}

	// The date bound is a window picked from a closed list — "All time", or the
	// last N months — and that one control is the whole row: there is no day
	// input to compose an ad-hoc bound in, and so no comparison dropdown
	// either, the upper half of a hand-built window having nothing left to set
	// it with.
	//
	// A window is resolved to a fixed day on the way in (recentCutoff), never
	// carried as the word: the selection is the URL here, so "last 6 months"
	// as a token would be one address answering a different question each
	// month, and one edge entry holding whichever answer got there first.
	const ALL_TIME = "all";
	// Stands for a bound this list does not offer. Picking it changes nothing;
	// it exists so the control can name the bound the rows were computed at.
	const CARRIED_BOUND = "carried";

	// Which item is selected, read back off the row's own value every time, so
	// there is no mode for the control to remember.
	const windowValue = (filter: DraftFilter): string => {
		if (filter.values.length === 0) return ALL_TIME;
		const months =
			filter.op === "gte" && filter.values.length === 1
				? RECENT_WINDOW_MONTHS.find((m) => recentCutoff(m) === filter.values[0])
				: undefined;
		return months === undefined ? CARRIED_BOUND : String(months);
	};

	// A hand-edited or bookmarked `f=played:lte:2026-01-01` is still the bound
	// the rows below were computed at — the Worker is asked with the URL's own
	// params — so the list carries it rather than reading as "All time" over a
	// corpus that is narrowed. Same move limitOptions makes for an off-menu
	// `?limit=`.
	const windowOptions = (filter: DraftFilter): SelectOption[] => {
		const options: SelectOption[] = [
			{ value: ALL_TIME, label: "All time" },
			...RECENT_WINDOW_MONTHS.map((m) => ({
				value: String(m),
				label: `Last ${m} months`,
			})),
		];
		if (windowValue(filter) === CARRIED_BOUND) {
			const op = opLabel(filter.op, "date");
			options.push({
				value: CARRIED_BOUND,
				label: `${op[0].toUpperCase()}${op.slice(1)} ${filter.values.join(", ")}`,
			});
		}
		return options;
	};

	function setWindow(
		index: number,
		filter: DraftFilter,
		key: string | null,
	): void {
		if (key === null || key === CARRIED_BOUND) return;
		patchFilter(index, {
			...filter,
			op: "gte",
			values: key === ALL_TIME ? [] : [recentCutoff(Number(key))],
		});
	}

	function setFilterKey(index: number, key: string | null): void {
		const spec =
			key === null ? null : source.filters.find((f) => f.key === key);
		if (!spec) return;
		const op = freeOp(spec, index);
		if (op === undefined) return;
		// A new column means new values: a nation token is not a turn number.
		patchFilter(index, { key: spec.key, op, values: [] });
	}

	function setFilterOp(index: number, op: string | null): void {
		const current = filters[index];
		const spec = specFor(current);
		if (!spec || op === null || !spec.ops.includes(op as FilterOp)) return;
		const next = op as FilterOp;
		// A range bound takes exactly one value, so crossing between the two
		// shapes keeps at most the first.
		patchFilter(index, {
			...current,
			op: next,
			values: isRangeOp(next) ? current.values.slice(0, 1) : current.values,
		});
	}

	// The two controls that feed this never offer a value it would drop: the
	// picker lists only what isn't already a chip, and both controls go
	// disabled at the value cap. The guards stay because `onValueKey` can
	// still send the same typed word twice.
	function addValue(index: number, value: string | null): void {
		const trimmed = value?.trim();
		if (!trimmed) return;
		const current = filters[index];
		if (current.values.includes(trimmed)) return;
		if (current.values.length >= catalog.limits.max_filter_values) return;
		patchFilter(index, { ...current, values: [...current.values, trimmed] });
	}

	function removeValue(index: number, value: string): void {
		const current = filters[index];
		patchFilter(index, {
			...current,
			values: current.values.filter((v) => v !== value),
		});
	}

	function onValueKey(event: KeyboardEvent, index: number): void {
		if (event.key !== "Enter") return;
		event.preventDefault();
		const input = event.currentTarget as HTMLInputElement;
		addValue(index, input.value);
		input.value = "";
	}

	// The picked-value chip and its remove button, as the challenge rules
	// editor renders them.
	const CHIP =
		"flex items-center gap-1 rounded bg-surface-raised px-1.5 py-0.5 text-xs text-gray-200";
	const CHIP_REMOVE = "text-gray-400 hover:text-danger";
	// INPUT_CLASS as it stands, with no padding of its own layered on: two
	// padding utilities in one class attribute are decided by Tailwind's
	// emission order and not by the order they are written in (see Select).
	const INPUT = `${INPUT_CLASS} text-xs text-tan disabled:opacity-50`;
</script>

<PanelInset {label}>
	{#snippet action()}
		<button
			type="button"
			class={COMPACT_BTN}
			disabled={filters.length >= catalog.limits.max_filters || !canAddFilter}
			onclick={addFilter}>+ {noun}</button
		>
	{/snippet}
	<div class="flex flex-col gap-2">
		{#each filters as filter, i (i)}
			{@const spec = specFor(filter)}
			{#if spec}
				{@const vocab = vocabularyFor(spec.vocabulary, catalog.rosters)}
				{@const atValueCap =
					filter.values.length >= catalog.limits.max_filter_values}
				<div class="flex flex-wrap items-center gap-1 pl-3">
					<Select
						value={filter.key}
						options={filterOptions(i)}
						onChange={(v) => setFilterKey(i, v)}
						ariaLabel="{noun} column"
					/>
					{#if spec.type !== "date"}
						<Select
							value={filter.op}
							options={opOptions(filter, i)}
							onChange={(v) => setFilterOp(i, v)}
							ariaLabel="{noun} comparison"
						/>
					{/if}

					{#if spec.type === "date"}
						<!-- One control for the rest of the row: the comparison and
						     the day are both inside the window it names. -->
						<Select
							value={windowValue(filter)}
							options={windowOptions(filter)}
							onChange={(v) => setWindow(i, filter, v)}
							ariaLabel="Date window"
						/>
					{:else if isRangeOp(filter.op)}
						<input
							class={INPUT}
							type="number"
							value={filter.values[0] ?? ""}
							aria-label="{noun} value"
							oninput={(e) =>
								patchFilter(i, {
									...filter,
									values: e.currentTarget.value ? [e.currentTarget.value] : [],
								})}
						/>
					{:else if spec.type === "boolean"}
						<Select
							value={filter.values[0] ?? "1"}
							options={[
								{ value: "1", label: "Yes" },
								{ value: "0", label: "No" },
							]}
							onChange={(v) =>
								patchFilter(i, { ...filter, values: v ? [v] : [] })}
							ariaLabel="{noun} value"
						/>
					{:else if vocab}
						<!-- Minus what's already a chip, so every value the picker
						     offers is one it can add — the same move the challenge
						     rules editor's `without` makes.

						     A Combobox rather than the Select beside it: these
						     rosters run to 49 techs and 30-odd laws, and the one
						     thing a reader of this row knows is the name of the
						     value they are after. The structural pickers above stay
						     Selects — a source, a measure, a column, an operator is
						     chosen from what is on offer, not searched for. -->
						<Combobox
							value=""
							options={vocab.options
								.filter((o) => !filter.values.includes(o))
								.map((o) => ({ value: o, label: vocab.label(o) }))}
							onChange={(v) => addValue(i, v)}
							disabled={atValueCap}
							resetAfterSelect
							ariaLabel="{noun} value"
						>
							<!-- The same picture the results table puts beside the value,
							     so a value is recognised in the picker, in the chip it
							     becomes, and in the answer. Nothing at all for a vocabulary
							     with no art — a map script, a tournament — which is what
							     keeps those lists from reserving room for one. -->
							{#snippet icon(value: string)}
								{#if vocab.icon}
									<ValueIcon
										src={vocab.icon(value)}
										round={spec.type === "identity"}
									/>
								{/if}
							{/snippet}
						</Combobox>
					{:else}
						<input
							class={INPUT}
							disabled={atValueCap}
							aria-label="{noun} value"
							onkeydown={(e) => onValueKey(e, i)}
						/>
					{/if}

					{#each filter.values as value (value)}
						{#if !isRangeOp(filter.op) && spec.type !== "boolean"}
							<span class={CHIP}>
								{#if vocab?.icon}
									<ValueIcon
										src={vocab.icon(value)}
										round={spec.type === "identity"}
									/>
								{/if}
								{vocab ? vocab.label(value) : value}
								<button
									type="button"
									class={CHIP_REMOVE}
									aria-label="Remove {value}"
									onclick={() => removeValue(i, value)}>×</button
								>
							</span>
						{/if}
					{/each}

					<button
						type="button"
						class={COMPACT_BTN}
						aria-label="Remove {noun.toLowerCase()}"
						onclick={() => onChange(filters.filter((_, j) => j !== i))}
						>×</button
					>
				</div>
			{/if}
		{/each}
	</div>
</PanelInset>
