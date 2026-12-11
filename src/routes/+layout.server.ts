import { isPhoneRequest } from "$lib/ui/phone-request";
import type { LayoutServerLoad } from "./$types";

// The server's pick of the phone layout (see $lib/ui/phone-layout.svelte).
// It reads only request headers, which SvelteKit doesn't track, so a
// client-side navigation never reruns it.
export const load: LayoutServerLoad = ({ request }) => ({
	phoneHint: isPhoneRequest(request.headers),
});
