<script lang="ts">
	// Shared nation selector for the per-nation stats panels (Families, Opening
	// laws, Tech). Controlled: the parent owns the selected value and the option
	// list (typically the ALL_NATIONS sentinel followed by real nations) and
	// handles changes. Labels render via the shared nationLabel helper.
	//
	// Rendered as a sticky, left-aligned bar matching the Yields toolbar
	// (same chrome as the subtab chip bar), so it stays reachable while
	// scrolling the panel's chart stack.
	//
	// The dropdown is the shared Select at the trigger the Turn order toolbar
	// uses (borderless, toggleSize), so the sticky stats toolbars draw one
	// dropdown rather than two.
	//
	// toolbarFlush pulls the bar out of a container's px-4 so it lines up with
	// the tab bar above. Only StatsView pads its tab content, so only it opts
	// in; a caller that doesn't pad (the tournament stats page) leaves it off,
	// or the bar hangs a rem left of both the tabs above it and the charts
	// below.

	import { STICKY_TOOLBAR_CLASS } from "$lib/ui/classes";
	import Select from "$lib/ui/Select.svelte";
	import { nationLabel } from "./charts/helpers";

	let {
		value,
		options,
		onChange,
		toolbarFlush = false,
	}: {
		value: string;
		options: string[];
		// eslint-disable-next-line no-unused-vars -- parameter in callback signature
		onChange: (value: string) => void;
		toolbarFlush?: boolean;
	} = $props();

	const selectOptions = $derived(
		options.map((n) => ({ value: n, label: nationLabel(n) })),
	);
</script>

<div class="{STICKY_TOOLBAR_CLASS} mb-4 gap-2 {toolbarFlush ? '-ml-4' : ''}">
	<!-- Select reports its placeholder value as null. No option here is the
	     placeholder (ALL_NATIONS is "__all__", not ""), so null never arrives. -->
	<Select
		{value}
		onChange={(v) => {
			if (v !== null) onChange(v);
		}}
		options={selectOptions}
		ariaLabel="Nation"
		borderless
		toggleSize
	/>
</div>
