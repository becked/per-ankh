// Whether a request comes from a phone, for the server's first pick of the
// layout (see phone-layout.svelte.ts). A phone browser either sends
// `Sec-CH-UA-Mobile: ?1` (Chromium) or puts the `Mobile` token in its
// User-Agent (Safari on iPhone, Firefox and Chromium on Android). Tablets send
// neither: Android tablets drop the token, and iPadOS Safari sends a Mac
// User-Agent.
export function isPhoneRequest(headers: Headers): boolean {
	if (headers.get("sec-ch-ua-mobile") === "?1") return true;
	return /\bMobile\b/.test(headers.get("user-agent") ?? "");
}
