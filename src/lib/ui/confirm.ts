// Promise-based confirm dialog. Replaces native confirm() while preserving its
// imperative ergonomics: `if (!(await confirmDialog({...}))) return;`. The
// singleton ConfirmDialogHost (mounted in the root layout) renders the active
// request and resolves the promise on confirm / cancel / dismiss.
import { writable } from "svelte/store";

export type ConfirmRequest = {
	title: string;
	message: string;
	confirmLabel?: string;
	cancelLabel?: string;
	// When true, the confirm button uses the destructive (brown/red) styling.
	destructive?: boolean;
};

// `alert` drops the Cancel button: see alertDialog.
type ActiveRequest = ConfirmRequest & {
	alert?: boolean;
	resolve: (ok: boolean) => void;
};

export const confirmRequest = writable<ActiveRequest | null>(null);

function open(req: ActiveRequest): void {
	// Resolve any in-flight request as cancelled before replacing it. In
	// practice all call sites await, so overlap shouldn't occur — this is
	// defensive.
	confirmRequest.update((prev) => {
		prev?.resolve(false);
		return req;
	});
}

export function confirmDialog(req: ConfirmRequest): Promise<boolean> {
	return new Promise<boolean>((resolve) => open({ ...req, resolve }));
}

// The same dialog with one OK button, for a failure the reader has to see
// and has no choice to make about. Nothing waits on the acknowledgement, so
// it returns nothing.
export function alertDialog(req: { title: string; message: string }): void {
	open({ ...req, confirmLabel: "OK", alert: true, resolve: () => {} });
}
