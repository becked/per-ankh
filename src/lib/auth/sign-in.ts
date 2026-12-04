// Promise-based sign-in dialog (#428), the same shape as confirmDialog
// ($lib/ui/confirm.ts): `await signInDialog({ reason }); return;`. The
// singleton SignInDialogHost (mounted in the root layout) renders the active
// request as the sign-in card and resolves the promise when the dialog is
// dismissed. Signing in leaves the page for Discord, so a resolved promise
// always means the reader stayed signed out.
//
// Two callers. A control any signed-in user can use, clicked by a signed-out
// viewer, opens it without making a request. A 401 handler opens it with
// `signedOut` for a session that expired after the page loaded. Either way
// sign-in returns to the same URL, and nothing reopens or submits by itself.
import { writable } from "svelte/store";

export type SignInRequest = {
	// One line naming what needs an account: "Sign in to download this save."
	reason: string;
	// The session expired under the page: the card's heading says so.
	signedOut?: boolean;
};

type ActiveRequest = SignInRequest & { resolve: () => void };

export const signInRequest = writable<ActiveRequest | null>(null);

// The sign-in card's heading on a page gate and on a control's dialog.
export const SIGN_IN_HEADING = "Sign in";

// The heading of the card a 401 handler opens, and the start of the
// signed-out banner's line.
export const SIGNED_OUT_HEADING = "You were signed out.";

export function signInDialog(req: SignInRequest): Promise<void> {
	return new Promise<void>((resolve) =>
		signInRequest.update((prev) => {
			// A second request replaces the first, which settles as dismissed.
			prev?.resolve();
			return { ...req, resolve };
		}),
	);
}
