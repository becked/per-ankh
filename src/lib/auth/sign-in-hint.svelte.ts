// The returning-user hint (#428): who last signed in on this browser, so a
// sign-in button can say "Sign in as <name>" and a visitor whose session ran
// out sees the signed-out banner.
//
// Sessions have a fixed 30-day TTL from login that reads don't extend
// (cloud/src/session.ts), so a regular user meets an expired session about
// once a month. The hint turns that into one click: Discord skips its consent
// screen for an app the user has already authorized.
//
// Client-only. The hint lives in localStorage and is read in an effect, so the
// server renders the generic sign-in copy and the name fills in after
// hydration. A cookie would let SSR render the name, but it would put one
// visitor's name into server-rendered HTML. Module state is written only from
// the root layout's effect, which the server never runs, so no request's hint
// can reach another's render.
//
// Every storage read and write is wrapped: a browser that blocks storage
// behaves as if there is no hint, and a close of the banner lasts only until
// the next page load.
import type { UserMe } from "$lib/api-cloud";

export interface SignInHint {
	user_id: string;
	display_name: string;
	avatar_url: string;
}

const HINT_KEY = "per-ankh:sign-in-hint";
// sessionStorage, so a closed banner stays closed for the rest of the browser
// session and comes back in the next one.
const BANNER_CLOSED_KEY = "per-ankh:signed-out-banner-closed";

const state = $state<{ hint: SignInHint | null; bannerClosed: boolean }>({
	hint: null,
	bannerClosed: false,
});

// Set by a sign-out on this page. /account signs out with a client-side
// navigation, after which the root layout can still hold the user it loaded
// before; that user must not write the hint back. Every sign-in leaves the
// page for Discord, so the flag never outlives a session that is really over.
let signedOutHere = false;

export function signInHint(): SignInHint | null {
	return state.hint;
}

export function signedOutBannerClosed(): boolean {
	return state.bannerClosed;
}

function parseHint(raw: string | null): SignInHint | null {
	if (raw == null) return null;
	try {
		const value: unknown = JSON.parse(raw);
		if (typeof value !== "object" || value === null) return null;
		const { user_id, display_name, avatar_url } = value as Record<
			string,
			unknown
		>;
		if (
			typeof user_id !== "string" ||
			typeof display_name !== "string" ||
			typeof avatar_url !== "string"
		) {
			return null;
		}
		return { user_id, display_name, avatar_url };
	} catch {
		return null;
	}
}

// Run by the root layout whenever its user changes. A signed-in user is
// written, so existing sessions get a hint without signing in again. No user
// reads back whatever an earlier session left.
export function syncSignInHint(user: UserMe | null): void {
	if (signedOutHere) return;
	if (user) {
		const hint: SignInHint = {
			user_id: user.user_id,
			display_name: user.display_name,
			avatar_url: user.avatar_url,
		};
		state.hint = hint;
		try {
			localStorage.setItem(HINT_KEY, JSON.stringify(hint));
		} catch {
			// Storage blocked: the hint lasts as long as this page does.
		}
		return;
	}
	try {
		state.hint = parseHint(localStorage.getItem(HINT_KEY));
	} catch {
		state.hint = null;
	}
	try {
		state.bannerClosed = sessionStorage.getItem(BANNER_CLOSED_KEY) !== null;
	} catch {
		// Storage blocked: the banner shows until it is closed on this page.
	}
}

// "Not you?" forgets the hint.
export function clearSignInHint(): void {
	state.hint = null;
	try {
		localStorage.removeItem(HINT_KEY);
	} catch {
		// Storage blocked: nothing was stored.
	}
}

// A sign-out forgets the hint for good: the next visit shows no signed-out
// banner.
export function forgetSignInHint(): void {
	signedOutHere = true;
	clearSignInHint();
}

export function closeSignedOutBanner(): void {
	state.bannerClosed = true;
	try {
		sessionStorage.setItem(BANNER_CLOSED_KEY, "1");
	} catch {
		// Storage blocked: closed until the next page load.
	}
}
