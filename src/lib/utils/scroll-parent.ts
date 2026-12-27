/** The nearest ancestor that scrolls vertically, or null when none does. */
export function scrollParent(el: HTMLElement): HTMLElement | null {
	for (let node = el.parentElement; node; node = node.parentElement) {
		if (/auto|scroll/.test(getComputedStyle(node).overflowY)) return node;
	}
	return null;
}
