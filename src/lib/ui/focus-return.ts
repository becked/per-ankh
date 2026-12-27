// Focus return on close, minus the scroll jump, for a bits-ui surface. bits-ui
// restores focus to whatever was focused before the surface opened, calling
// `.focus()` with no `preventScroll` (focus-scope.svelte.js
// #handleCloseAutoFocus). When that element sits off-screen the browser drags
// its scroll container back to it. This takes the restore over: same element,
// scroll suppressed.
export function createFocusReturn(): {
	remember: () => void;
	restore: (event: Event) => void;
} {
	let preFocused: HTMLElement | null = null;

	return {
		// Call from onOpenAutoFocus. Capture matches bits-ui's own: mount()
		// registers the scope — snapshotting document.activeElement — then fires
		// onOpenAutoFocus synchronously, moving focus only in a later frame. So
		// activeElement here is still the element bits-ui memorized, and there is
		// no second source of truth to drift.
		remember() {
			const active = document.activeElement;
			preFocused =
				active instanceof HTMLElement && active !== document.body
					? active
					: null;
		},
		// Call from onCloseAutoFocus.
		restore(event) {
			event.preventDefault();
			const el = preFocused;
			preFocused = null; // don't pin a detached node
			if (el && document.contains(el)) el.focus({ preventScroll: true });
		},
	};
}
