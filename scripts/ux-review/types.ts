// Shared types for the UX-review capture bundle (`./per-ankh ux-review`).

import type { Breakpoint } from "../lib/page-capture";

// Re-exported so this module stays the single import site for everything the
// bundle is described in terms of; the capture primitives own the definition,
// since `screenshot` lays its viewports out the same way.
export type { Breakpoint };

// The two auth passes. `anon` is the signed-out surface; `auth` runs the same
// browser with a session cookie.
export type Pass = "anon" | "auth";

// The pages a bundle groups its screens under: a screen's `page`, the middle
// of its shot filenames, and what `--page` scopes a run to. A union rather
// than a string so that each capture's guard and its records name a page the
// labels in render.ts know. A misspelt guard is then a type error, which
// shows in an editor. No configured check reads scripts/: `npm run check` and
// `tsc` take the root tsconfig, whose include is src/ and test/, and tsx does
// not check types. So nothing stops the run.
export type PageKey =
	| "home"
	| "games"
	| "game-detail"
	| "game-map"
	| "game-screenshots"
	| "user-profile"
	| "account"
	| "article"
	| "article-editor"
	| "challenges"
	| "challenge"
	| "stats"
	| "stats-explore"
	| "players"
	| "tournaments"
	| "tournament-detail"
	| "tournament-guide"
	| "admin"
	| "redirects";

// The identities one run captures against.
//   gameId            the public game whose detail tabs are walked
//   userId            the public profile captured anonymously (the game's
//                     owner)
//   authUserId        the user the signed-in pass is minted a session for
//   authLabel         that user's discord_username, for display only
//   screenshotGameId  the game the screenshots view is captured on — a second
//                     game, because the walked one is random and almost never
//                     has a screenshot. Null when no local game does, which
//                     drops that view from the bundle.
//   articleSlug         the published article the article page is captured on. Null
//                     when local D1 has none, which drops that page.
//   ownArticleId        the signed-in user's most recently edited article, which
//                     the editor is captured on. Null when they have none,
//                     which drops the editor.
//   challengeNumber   the challenge the challenge page is captured on. Null
//                     when local D1 has none, which drops that page.
export interface ReviewIds {
	gameId: string;
	userId: string;
	authUserId: string;
	authLabel: string | null;
	screenshotGameId: string | null;
	articleSlug: string | null;
	ownArticleId: string | null;
	challengeNumber: number | null;
}

// One (pass × page × tab) capture at one breakpoint. Exactly one of `buf`,
// `error`, `note` is set: a JPEG, a failure reason, or verification text for
// the screens that are checked rather than shot.
export interface CaptureRecord {
	id: string;
	pass: Pass;
	page: PageKey;
	tab: string | null;
	title: string;
	route: string;
	state: string;
	buf?: Buffer;
	error?: string;
	note?: string;
}

// A screen accumulates one CaptureRecord per breakpoint. `shots` maps a
// breakpoint id to the bundle-relative JPEG path, `errors` to the reason
// that breakpoint has none.
export interface Screen {
	id: string;
	pass: Pass;
	page: PageKey;
	tab: string | null;
	title: string;
	route: string;
	state: string;
	shots: Record<string, string>;
	errors: Record<string, string>;
	note?: string;
}

// Bundle-level header, written into manifest.json and rendered into both the
// README and the viewer.
export interface ReviewMeta {
	generatedAt: string;
	baseUrl: string;
	ids: ReviewIds;
	breakpoints: Breakpoint[];
	// The `--page` key of a scoped run, or null for the full walk.
	page: PageKey | null;
}
