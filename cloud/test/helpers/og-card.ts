// Fixtures shared by the two link-preview card tests
// (integration/games/og-card.test.ts and integration/articles/og-card.test.ts).

import { env } from "cloudflare:test";
import { expect } from "vitest";

// The PNG signature, then the IHDR width/height — the only two numbers that
// have to match what the page declares as og:image:width / :height.
export function pngSize(bytes: Uint8Array): { width: number; height: number } {
	const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
	expect([...bytes.slice(0, 8)]).toEqual(signature);
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	return { width: view.getUint32(16), height: view.getUint32(20) };
}

// What the og_card_view read budget has counted, across both card routes.
export async function countCardViews(): Promise<number> {
	const row = await env.SHARE_DB.prepare(
		`SELECT COUNT(*) AS n FROM events WHERE event_type = 'og_card_view'`,
	).first<{ n: number }>();
	return row?.n ?? 0;
}
