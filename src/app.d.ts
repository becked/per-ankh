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
	interface PageData {
		// The server's pick of the phone layout, from the root
		// +layout.server.ts. Read it through phoneLayout
		// ($lib/ui/phone-layout.svelte), which hands over to the width once
		// the page hydrates.
		phoneHint?: boolean;
	}
	// interface PageState {}
	// interface Platform {}
}
