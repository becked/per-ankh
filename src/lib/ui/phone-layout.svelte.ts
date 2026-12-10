// Which layout a page renders: the desktop one, or a phone's (#454).
//
// The server picks first, from the request (isPhoneRequest, read by the root
// +layout.server.ts), so the SSR'd HTML is already the layout the device
// gets. Once the page hydrates, the width decides: a viewport narrower than
// Tailwind's `sm` (640px) is a phone, and anything wider is not. The CSS-only
// phone fixes use the same `max-sm:` line, so the two never disagree.
//
// A tablet is wider than that and gets the desktop layout. Its touch changes
// are keyed on `pointer: coarse` (the `pointer-coarse:` variant in
// tailwind.config.js), because iPadOS Safari sends a Mac User-Agent.
import { page } from "$app/state";
import { MediaQuery } from "svelte/reactivity";

const narrow = new MediaQuery("(max-width: 639.98px)", false);

// False on the server and until the root layout hydrates. Module state is
// safe here because only the client ever sets it.
let confirmed = $state(false);

// Called once by the root +layout.svelte after hydration.
export function confirmPhoneLayout(): void {
	confirmed = true;
}

export const phoneLayout = {
	get current(): boolean {
		return confirmed ? narrow.current : page.data.phoneHint === true;
	},
};
