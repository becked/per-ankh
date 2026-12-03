// SvelteKit ambient app declarations.

declare namespace App {
	interface Error {
		message: string;
		// A page gate's reason line (#428): what needs an account, shown on the
		// sign-in card the root +error.svelte renders for a 401. Set by
		// signInRequired ($lib/utils/load-errors).
		signInReason?: string;
	}
	// interface Locals {}
	// interface PageData {}
	// interface PageState {}
	// interface Platform {}
}
