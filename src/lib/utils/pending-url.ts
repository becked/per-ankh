import { navigating, page } from "$app/state";

// The URL a pending navigation is taking this page to, or null when none is.
// page.url and a load's data don't advance until the navigation lands, so a
// control that steers by them reads a second click as a repeat of the first.
// Only a navigation that stays on this pathname counts. One to another page
// says nothing about where this page is heading, and a control that built its
// next URL from it would navigate to that page.
export function pendingUrlOnThisPath(): URL | null {
	const to = navigating.to;
	return to != null && to.url.pathname === page.url.pathname ? to.url : null;
}
