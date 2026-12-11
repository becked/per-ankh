<script lang="ts">
	// Shared styled popover (wraps bits-ui Popover). Replaces the hand-rolled
	// `fixed inset-0 z-50` modal overlays the tournament surface used to carry —
	// non-blocking, anchored to its trigger, dismissed by click-outside + Escape.
	// Theme mirrors the other $lib/ui wrappers (blue-gray surface, black border).
	//
	// Two usage modes:
	//   1. Trigger-anchored (the common case): pass a `trigger` snippet and bind
	//      `open` (or leave it — the trigger toggles the internal state). The
	//      content floats off the trigger element.
	//   2. Externally-anchored: omit `trigger`, control `open` from the parent,
	//      and pass `customAnchor` (a selector string or element). Used by the
	//      match popover, whose trigger is a bracket cell rendered elsewhere.
	//
	// On a phone the panel opens as a bottom sheet instead (#454): a bits-ui
	// Dialog pinned to the foot of the screen at full width, because a panel
	// anchored beside its trigger runs off a 375px screen. The anchor, side,
	// align and width props don't apply to it. A sheet the page dismisses
	// ("close") dims the page behind it, and a tap there closes it. A sheet the
	// pointer owns ("ignore", the map's cards) leaves the page live behind it
	// and carries its own close button instead, unless the caller turns it off
	// (`sheetClose`).
	import { Dialog, Popover } from "bits-ui";
	import type { Snippet } from "svelte";
	import { phoneLayout } from "$lib/ui/phone-layout.svelte";
	import type { Measurable } from "$lib/ui/types";

	type Side = "top" | "right" | "bottom" | "left";
	type Align = "start" | "center" | "end";
	type InteractOutsideBehavior =
		"close" | "defer-otherwise-close" | "defer-otherwise-ignore" | "ignore";

	let {
		open = $bindable(false),
		side = "bottom",
		align = "end",
		sideOffset = 8,
		customAnchor = null,
		updatePositionStrategy = "optimized",
		interactOutsideBehavior = "close",
		contentClass = "w-[min(92vw,28rem)]",
		frameClass = "border-4 border-surface-raised bg-blue-gray p-5 shadow-lg",
		ariaLabel,
		autoFocus = true,
		sheetClose = true,
		onOpenChange,
		onpointerenter,
		onpointerleave,
		oncontextmenu,
		trigger,
		children,
	}: {
		open?: boolean;
		side?: Side;
		align?: Align;
		sideOffset?: number;
		customAnchor?: string | HTMLElement | Measurable | null;
		// How often the floating panel re-measures its anchor. bits-ui's
		// default only recomputes on scroll/resize; "always" re-measures every
		// animation frame, which the map's popovers need — their anchor moves
		// with a pan or a zoom, neither of which fires either event.
		updatePositionStrategy?: "optimized" | "always";
		// What an outside interaction does to the panel. bits-ui's default
		// closes it, which is right for a panel the page is meant to dismiss.
		// "ignore" holds it open, for one the POINTER owns rather than the
		// page — the map's two cards, anchored to a marker drawn inside the
		// canvas or a banner floating over it. Both are outside the portaled
		// panel, so the default took the card down at the start of every pan
		// and on a click on the thing it is open on. Escape closes it either
		// way.
		interactOutsideBehavior?: InteractOutsideBehavior;
		// Width / size override for the floating panel. The surface, rounding,
		// scroll, and shadow are fixed; width varies per use.
		contentClass?: string;
		// Border, surface background, padding, and shadow of the floating panel.
		// Defaults to the standard dark frame; callers can drop the border,
		// recolor the surface, thin the padding, or deepen the shadow (e.g. the
		// match popover, whose own header bar already frames the content).
		frameClass?: string;
		ariaLabel?: string;
		// Whether opening moves focus into the panel. True is right for a
		// panel a click or a keypress asked for. A panel the POINTER opens
		// passes false: taking focus there would pull it off whatever the
		// keyboard was on, and where the anchor's own focus is what opens the
		// panel, the two chase each other — focus in, anchor blurs, panel
		// closes, focus returns, panel opens. With it false nothing moves, so
		// there is nothing to restore on close either.
		autoFocus?: boolean;
		// Whether a sheet the pointer owns carries its own close button. The
		// map's cards turn it off while locked, when the card's header has a ✕
		// that closes it, so a phone doesn't show two.
		sheetClose?: boolean;
		// eslint-disable-next-line no-unused-vars -- parameter in callback signature
		onOpenChange?: (open: boolean) => void;
		// Pointer crossings on the panel itself, for a caller that opens on
		// hover: the panel is the far side of the gap the pointer travels, so
		// it has to be able to hold its own open.
		// eslint-disable-next-line no-unused-vars -- parameter in callback signature
		onpointerenter?: (event: PointerEvent) => void;
		// eslint-disable-next-line no-unused-vars -- parameter in callback signature
		onpointerleave?: (event: PointerEvent) => void;
		// A right-click on the panel, for a caller that floats one over a
		// surface with a contextmenu handler of its own: the panel is
		// rendered on `document.body`, so that handler doesn't cover it and
		// the browser's menu opens over the surface.
		// eslint-disable-next-line no-unused-vars -- parameter in callback signature
		oncontextmenu?: (event: MouseEvent) => void;
		// Receives bits-ui's trigger props to spread onto the caller's own button
		// element, so existing trigger markup/styling is preserved verbatim.
		trigger?: Snippet<[{ props: Record<string, unknown> }]>;
		children: Snippet;
	} = $props();

	// Focus return on close, minus the scroll jump. bits-ui restores focus to
	// whatever was focused before the popover opened, calling `.focus()` with no
	// `preventScroll` (focus-scope.svelte.js #handleCloseAutoFocus). When that
	// element sits off-screen the browser drags its scroll container back to it
	// — and because the close fires on pointerdown, the page moves mid-click and
	// `click` never lands on the element you aimed at. On the tournament page
	// that meant a second bracket cell opened nothing and snapped you back to
	// the first (#231). We take the restore over: same element, scroll
	// suppressed.
	let preFocused: HTMLElement | null = null;

	// Capture matches bits-ui's own: mount() registers the scope — snapshotting
	// document.activeElement — then fires onOpenAutoFocus synchronously, moving
	// focus only in a later frame. So activeElement here is still the element
	// bits-ui memorized, and there is no second source of truth to drift.
	function rememberPreFocus(): void {
		const active = document.activeElement;
		preFocused =
			active instanceof HTMLElement && active !== document.body ? active : null;
	}

	function restorePreFocus(event: Event): void {
		event.preventDefault();
		const el = preFocused;
		preFocused = null; // don't pin a detached node
		if (el && document.contains(el)) el.focus({ preventScroll: true });
	}

	function handleOpenAutoFocus(event: Event): void {
		if (!autoFocus) {
			event.preventDefault();
			return;
		}
		rememberPreFocus();
	}

	// Nothing was moved when `autoFocus` is false, so the close just stands
	// down rather than hauling focus back to an anchor the caller may have
	// tabbed away from.
	function handleCloseAutoFocus(event: Event): void {
		if (!autoFocus) {
			event.preventDefault();
			return;
		}
		restorePreFocus(event);
	}

	const sheet = $derived(phoneLayout.current);
	const sheetIsModal = $derived(interactOutsideBehavior !== "ignore");
</script>

{#if sheet}
	<Dialog.Root bind:open {onOpenChange}>
		{#if trigger}
			<Dialog.Trigger>
				{#snippet child({ props })}
					{@render trigger({ props })}
				{/snippet}
			</Dialog.Trigger>
		{/if}
		<Dialog.Portal>
			{#if sheetIsModal}
				<Dialog.Overlay class="fixed inset-0 z-50 bg-black/60" />
			{/if}
			<Dialog.Content
				{interactOutsideBehavior}
				trapFocus={sheetIsModal}
				preventScroll={sheetIsModal}
				onOpenAutoFocus={handleOpenAutoFocus}
				onCloseAutoFocus={handleCloseAutoFocus}
				{onpointerenter}
				{onpointerleave}
				{oncontextmenu}
				aria-label={ariaLabel}
				class="fixed inset-x-0 bottom-0 z-50 max-h-[85dvh] overflow-y-auto rounded-t-lg text-tan {frameClass}"
			>
				{#if !sheetIsModal && sheetClose}
					<div class="flex justify-end">
						<Dialog.Close
							class="-mr-1 -mt-1 p-1 text-tan opacity-70 transition-colors hover:text-orange hover:opacity-100"
							aria-label="Close"
						>
							<svg
								xmlns="http://www.w3.org/2000/svg"
								class="h-5 w-5"
								fill="none"
								viewBox="0 0 24 24"
								stroke="currentColor"
								stroke-width="2"
								aria-hidden="true"
							>
								<path
									stroke-linecap="round"
									stroke-linejoin="round"
									d="M6 18L18 6M6 6l12 12"
								/>
							</svg>
						</Dialog.Close>
					</div>
				{/if}
				{@render children()}
				<!-- Clear of the home indicator. -->
				<div class="h-[env(safe-area-inset-bottom)]"></div>
			</Dialog.Content>
		</Dialog.Portal>
	</Dialog.Root>
{:else}
	<Popover.Root bind:open {onOpenChange}>
		{#if trigger}
			<Popover.Trigger>
				{#snippet child({ props })}
					{@render trigger({ props })}
				{/snippet}
			</Popover.Trigger>
		{/if}
		<Popover.Portal>
			<Popover.Content
				{side}
				{align}
				{sideOffset}
				{customAnchor}
				{updatePositionStrategy}
				{interactOutsideBehavior}
				onOpenAutoFocus={handleOpenAutoFocus}
				onCloseAutoFocus={handleCloseAutoFocus}
				{onpointerenter}
				{onpointerleave}
				{oncontextmenu}
				aria-label={ariaLabel}
				class="z-50 max-h-[85vh] overflow-y-auto rounded-lg text-tan {frameClass} {contentClass}"
			>
				{@render children()}
			</Popover.Content>
		</Popover.Portal>
	</Popover.Root>
{/if}
