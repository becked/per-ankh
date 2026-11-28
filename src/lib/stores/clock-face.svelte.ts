// The viewer's sticky 12/24-hour clock FACE — whether a local time reads
// "7:30 PM" or "19:30". Companion to the UTC/local zone preference (pa_zone,
// zone-preference.svelte.ts beside it): that one picks which clock a time is
// read on, this one picks how that clock is written. Both persist through the
// shared preference-cookie policy in $lib/utils/pref-cookie.svelte.
//
// Unset means "follow the browser", which is what every viewer got before this
// control existed. An explicit choice exists because the browser cannot answer
// the question: every OS has a 24-hour setting and none of them expose it to
// JS, so Intl answers from the LANGUAGE instead. CLDR ships no en-XX tailoring
// for Belarus, Russia, Brazil, Türkiye, China or most of the Balkans, so an
// English-language browser in any of them falls back to bare "en" and reports
// an American face to a reader whose own OS writes 19:00. Western Europe is
// unaffected — en-DE, en-FR, en-PL and friends all have tailorings and already
// read 24-hour.
//
// A module singleton, as the zone preference beside it is: the face is a
// property of the viewer, not of a tournament, and governs any local time the
// app renders. Calling clockFaceIs12Hour() inside a template or $derived
// subscribes to it, so a flip re-renders every time on the page — the same
// mechanism nowMs() uses in now.svelte.ts.
import { viewerUses12Hour } from "$lib/utils/formatting";
import { prefCookieState } from "$lib/utils/pref-cookie.svelte";

type ClockFace = "12" | "24";

function parseFace(v: string | null): ClockFace | null {
	return v === "12" || v === "24" ? v : null;
}

const face = prefCookieState<ClockFace>("pa_clock", parseFace, () =>
	viewerUses12Hour() ? "12" : "24",
);

/**
 * Whether local times should render on a 12-hour face ("7:30 PM") rather than a
 * 24-hour one ("19:30") — the viewer's explicit choice when they've made one,
 * otherwise whatever their browser reports. Pass the result to the schedule
 * formatters in $lib/utils/formatting; read it in a template or $derived and a
 * flip re-renders the surface.
 */
export function clockFaceIs12Hour(): boolean {
	return face.get() === "12";
}

/**
 * Record an explicit face and remember it app-wide for a year. Called only from
 * the header toggle, so the cookie is written on a real choice and never on a
 * passive render (mirroring setClockZone).
 */
export function setClockFace(next: ClockFace): void {
	face.set(next);
}
