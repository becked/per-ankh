// The one place the app's client-side UI preferences agree on cookie policy:
// app-global (path=/), a year long, SameSite=Lax, and no HttpOnly since JS both
// writes and reads them. The UTC/local zone (pa_zone, stores/zone-preference)
// and the 12/24-hour clock face (pa_clock, stores/clock-face) both ride it, so
// the policy can't drift between them — a change to the max-age or the SameSite
// stance lands on every preference at once.
//
// Values come back raw and each caller narrows them itself, so an unset,
// unknown, or hand-edited cookie falls through to that caller's default instead
// of being trusted.

const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

/**
 * The raw value of a preference cookie, or null when it isn't set — and always
 * on the server, which has no `document` to read.
 *
 * @param name - the cookie name, e.g. "pa_zone"
 */
export function readPrefCookie(name: string): string | null {
	if (typeof document === "undefined") return null;
	// Scanned rather than matched by regex: the name is compared after trimming
	// the "; " separator, so a neighbouring cookie whose name merely ENDS with
	// this one (xpa_zone) can't match, and the caller's guard rejects anything
	// whose value isn't one of its own.
	for (const entry of document.cookie.split(";")) {
		const eq = entry.indexOf("=");
		if (eq === -1) continue;
		if (entry.slice(0, eq).trim() === name) return entry.slice(eq + 1).trim();
	}
	return null;
}

/**
 * Persist a preference app-globally for a year. A no-op on the server.
 *
 * @param name - the cookie name, e.g. "pa_zone"
 * @param value - the value to store; callers pass their own narrowed union
 */
export function writePrefCookie(name: string, value: string): void {
	if (typeof document === "undefined") return;
	document.cookie = `${name}=${value}; path=/; max-age=${ONE_YEAR_SECONDS}; samesite=lax`;
}

/**
 * A preference cookie held as reactive state, for a module that owns one
 * viewer-wide preference. `get()` returns the saved value, or `fallback()`
 * while nothing valid is saved. Reading `get()` in a template or $derived
 * subscribes to it, so `set` re-renders every surface that reads it.
 *
 * Call it at module scope, so the cookie is read once at module load. On the
 * client that is app bootstrap, before the first component renders, so a saved
 * choice is already in place for the first paint after hydration. On the
 * server there is no document and the state starts unset, so the module never
 * carries a choice between requests. `set` writes the cookie, so call it only
 * on an explicit choice and never on a passive render.
 *
 * @param name - the cookie name, e.g. "pa_zone"
 * @param parse - narrows the raw value; null when it is unset or unrecognised
 * @param fallback - the value while nothing is saved, evaluated on every read
 */
export function prefCookieState<T extends string>(
	name: string,
	parse: (raw: string | null) => T | null,
	fallback: () => T,
): { get(): T; set(next: T): void } {
	let saved = $state<T | null>(parse(readPrefCookie(name)));
	return {
		get: () => saved ?? fallback(),
		set(next: T): void {
			saved = next;
			writePrefCookie(name, next);
		},
	};
}
