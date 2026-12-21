// The search box of a list whose search lives in the URL's `?q`. What the box
// holds is written to the URL 300 ms after the last keystroke. A search that
// arrives from elsewhere, such as a link that opens the list with its own `?q`,
// replaces what the box holds. `git grep -n 'UrlSearchBox'` finds the lists.
//
// Construct it while a component initializes: it starts two effects.
import { untrack } from "svelte";

const DEBOUNCE_MS = 300;

export class UrlSearchBox {
	text = $state("");
	// The q this box last wrote, so its own write landing is told apart from a
	// search that arrives from elsewhere.
	#sent: string;

	constructor(
		// The URL's `?q` as the list's load read it, null when absent.
		current: () => string | null,
		// Writes `?q`, or removes it on null.
		write: (q: string | null) => void,
	) {
		const initial = untrack(current) ?? "";
		this.text = initial;
		this.#sent = initial;

		// Comparing against the URL's value keeps the writer from looping once
		// the load catches up.
		$effect(() => {
			const v = this.text.trim();
			if (v === (current() ?? "")) return;
			const timer = setTimeout(() => {
				this.#sent = v;
				write(v || null);
			}, DEBOUNCE_MS);
			return () => clearTimeout(timer);
		});

		$effect(() => {
			const q = current() ?? "";
			if (q === this.#sent) return;
			this.#sent = q;
			this.text = q;
		});
	}
}
