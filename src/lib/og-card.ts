// The facts about the link-preview cards that both packages have to agree on:
// the renderer version, the query string that carries it, and the pixel size.
// The Worker renders the cards (cloud/src/og-card/) and the game and article
// pages declare them to crawlers, so each of these is read from here by both.
//
// ── Renderer version ──
//
// The second segment of a card's cache key, beside the game's `updated_at` or
// the article's `published_at`.
//
// `GET /v1/games/:id/card.png` and `GET /v1/articles/:id/card.png` are stored for
// a day at the edge and a year in the browser (cloud/src/og-card/handler.ts),
// and a Worker deploy purges neither. The row's version moves when the *game*
// or *article* changes; nothing moves when the *renderer* changes, so without
// this a card drawn by an older renderer keeps being served — for a day to
// everyone, and for a year to whoever already has it. Bump it whenever a
// change alters what a card looks like, in card-svg.ts or article-card-svg.ts
// (cloud/src/og-card/) or in a module they draw with, such as svg.ts beside
// them. One version covers both cards, so a bump for one re-renders the
// other's too, once per URL. Nothing in circulation breaks: the handler
// answers a superseded URL with a redirect to the current one, and Discord's
// own CDN holds the picture it already unfurled either way.
//
// It lives in src/lib/ rather than beside the renderer because both packages
// have to agree on it and only this direction is importable — cloud/ already
// imports src/lib/* modules (card-svg.ts does), while the browser bundle
// cannot reach a Worker module.
export const OG_CARD_VERSION = 2;

// ── Query string ──
//
// What a card URL carries after the `?`: the row's version, then the
// renderer's. The Worker renders only this exact string and redirects every
// other one to it, comparing the whole string because that is what the edge
// keys on, so the page that declares the URL and the handler that checks it
// both build it here.
export function cardSearch(version: string): string {
	return `v=${encodeURIComponent(version)}&c=${OG_CARD_VERSION}`;
}

// ── Pixel size ──
//
// What card-svg.ts and article-card-svg.ts draw on, and what the game and article
// pages declare to crawlers as og:image:width / og:image:height. Fixed for
// every card — the Worker renders one canvas size, and a game with nothing to
// chart centres its rows inside it rather than coming out shorter, which is
// what lets one declared pair be true of every card.
//
// Here rather than beside the renderer for the same reason OG_CARD_VERSION
// is: the two packages have to agree and only this direction is importable.
// One definition rather than two that say "change both" — a disagreement
// shows as an embed whose image slot is the wrong shape, which the crawler
// lays out before the bytes land and does not re-measure after.
export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 630;
