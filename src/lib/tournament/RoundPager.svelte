<script lang="ts" generics="K extends string">
	// One round per screen, for a tournament's bracket views on a phone
	// (#454): a chip per round on a tab bar, and the chosen round below it.
	// A chip, or a sideways swipe over the round, moves between them.
	//
	// The swipe is read from pointer events on the round rather than from a
	// scroll-snapped strip, so each round keeps its own height. `touch-pan-y`
	// leaves vertical scrolling to the browser and hands the sideways
	// gesture here.
	import { Tabs } from "bits-ui";
	import { untrack, type Snippet } from "svelte";
	import { TAB_BAR_CLASS, TAB_TRIGGER_CLASS } from "$lib/ui/classes";

	let {
		pages,
		initial,
		page,
		ariaLabel,
	}: {
		pages: { key: K; label: string }[];
		// The round it opens on.
		initial: K;
		page: Snippet<[K]>;
		ariaLabel: string;
	} = $props();

	let value = $state<string>(untrack(() => initial));

	// A sideways move this far, and twice as far as it went up or down,
	// turns the page. Shorter or steeper is a tap or a scroll.
	const SWIPE_MIN_PX = 60;
	let start: { pointerId: number; x: number; y: number } | null = null;

	function step(by: number): void {
		const i = pages.findIndex((p) => p.key === value);
		const next = pages[i + by];
		if (next) value = next.key;
	}

	function handlePointerDown(e: PointerEvent): void {
		if (e.pointerType === "mouse") return;
		start = { pointerId: e.pointerId, x: e.clientX, y: e.clientY };
	}

	function handlePointerUp(e: PointerEvent): void {
		if (start === null || e.pointerId !== start.pointerId) return;
		const dx = e.clientX - start.x;
		const dy = e.clientY - start.y;
		start = null;
		if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < 2 * Math.abs(dy)) return;
		step(dx < 0 ? 1 : -1);
	}

	// A swipe, or the round it opens on, can be a chip the tab bar has
	// scrolled out of view. Only the bar scrolls to it: scrollIntoView also
	// scrolls the page, and on load it moved the page down to the bar.
	let listEl = $state<HTMLElement | null>(null);
	$effect(() => {
		value;
		const list = listEl;
		const chip = list?.querySelector<HTMLElement>('[data-state="active"]');
		if (!list || !chip) return;
		const bar = list.getBoundingClientRect();
		const box = chip.getBoundingClientRect();
		if (box.left < bar.left) list.scrollLeft += box.left - bar.left;
		else if (box.right > bar.right) list.scrollLeft += box.right - bar.right;
	});
</script>

<Tabs.Root bind:value>
	<Tabs.List bind:ref={listEl} class={TAB_BAR_CLASS} aria-label={ariaLabel}>
		{#each pages as p (p.key)}
			<Tabs.Trigger value={p.key} class={TAB_TRIGGER_CLASS}>
				{p.label}
			</Tabs.Trigger>
		{/each}
	</Tabs.List>
	{#each pages as p (p.key)}
		<Tabs.Content
			value={p.key}
			class="touch-pan-y"
			onpointerdown={handlePointerDown}
			onpointerup={handlePointerUp}
			onpointercancel={() => (start = null)}
		>
			{@render page(p.key)}
		</Tabs.Content>
	{/each}
</Tabs.Root>
