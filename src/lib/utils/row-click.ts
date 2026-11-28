// For a clickable row whose cells also hold links. The row's click handler
// returns early when this is true, so a click on a link navigates once.
//
// The link must not call stopPropagation() instead. SvelteKit's router
// handles link clicks from a listener on document.documentElement. A click
// stopped at the anchor never reaches that listener, so the browser follows
// the href as a full document load: the hover preload is discarded and the
// root layout's reads run again (issue #398).
export function isLinkClick(e: MouseEvent): boolean {
	return e.target instanceof Element && e.target.closest("a[href]") !== null;
}
