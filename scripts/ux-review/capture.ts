// Per-screen capture against the running dev server. Every function here
// takes a Playwright page already sized to one breakpoint and returns
// CaptureRecords; writing files is the orchestrator's job (index.ts).
//
// Each (pass × page × tab) is one "screen", captured at every breakpoint via
// a *fresh navigation* at that viewport — components that pick a layout at
// mount (responsive nav, ECharts/deck.gl sizing) won't re-derive it on a
// resize, so we re-navigate rather than resize a live page.
//
// The one resize of a live page is shootFullLength's (../lib/page-capture.ts).
// It changes only the height, so a layout picked from the width at mount
// stays, and it restores the height after the shot.

import type { Page } from "playwright";

import type { TournamentPage } from "../../src/lib/api-cloud";
import { settle, shoot, shootFullLength } from "../lib/page-capture";
import type {
	Breakpoint,
	CaptureRecord,
	PageKey,
	Pass,
	ReviewIds,
} from "./types";

// Captured at deviceScaleFactor 1, so the JPEG is the screen's CSS-pixel
// width. That keeps the files small and still sharp enough for the lightbox
// to read type.
// Tablet landscape is 1024 wide, where Tailwind's `lg:` variants switch on, so
// it shows those layouts at their narrowest. Mobile is the iPhone SE and mini
// width, narrower than the 390 of most recent iPhones. It is captured as a
// phone, so it gets the phone layout from the first request.
// Desktop is 1080p, the most common desktop display. Its pages pass the `wide`
// container size (tailwind.config.js), so it shows the wide-screen layouts
// with less room than Wide gives them. Wide is a 27-inch 2560×1440 display at
// 100% scaling.
export const BREAKPOINTS: Breakpoint[] = [
	{ id: "mobile", label: "Mobile", width: 375, height: 812, phone: true },
	{ id: "tablet", label: "Tablet", width: 768, height: 1024 },
	{
		id: "tablet-landscape",
		label: "Tablet landscape",
		width: 1024,
		height: 768,
	},
	{ id: "laptop", label: "Laptop", width: 1440, height: 900 },
	{ id: "desktop", label: "Desktop", width: 1920, height: 1080 },
	{ id: "wide", label: "Wide", width: 2560, height: 1440 },
];

// The breakpoint the viewer opens on: Desktop, the most common display.
export const DEFAULT_BREAKPOINT_ID = "desktop";

interface GameTab {
	label: string;
}

// Game-detail tabs in nav order, mirroring GAME_TABS in
// src/lib/game-detail/game-tabs.svelte.ts, which GameDetailView renders.
// `label` is each tab's accessible name: its trigger's (bits-ui Tabs.Trigger
// emits role="tab") and, on a phone, its row's and that of the dialog the row
// opens. getByRole matches by accessible name and survives Tailwind churn.
// "Timeline" is commented out of GAME_TABS ("hidden pending redesign") so it's
// omitted here.
const GAME_TABS: GameTab[] = [
	{ label: "Overview" },
	{ label: "Events" },
	{ label: "Laws" },
	{ label: "Techs" },
	{ label: "Orders" },
	{ label: "Yields" },
	{ label: "Military" },
	{ label: "Cities" },
	{ label: "Economy" },
	{ label: "Wonders" },
	{ label: "Families" },
	{ label: "Religion" },
	{ label: "Specialists" },
	{ label: "Settings" },
];

// User-profile tabs are URL-driven (?tab=…) and the load() refetches per tab,
// so we navigate by URL rather than clicking. In the order ProfilePage's
// Tabs.List renders them, minus the tabs no pass can reach: Tournaments and
// Videos need the profile to have a tournament or a channel, and Suggested is
// the owner's own.
//
// `optional` marks a tab a user can lack: a profile without screenshots or
// achievements, or a visitor's view of one without a published article. That
// absence is a fact about the user, not a capture failure, so the tab is
// skipped rather than recorded as an error. The check matters because
// profile-load falls a stale ?tab=screenshots, ?tab=articles or
// ?tab=achievements back to the default tab, so without it the shot would be
// a second copy of Overview filed under that tab's name. The owner pass
// always has Articles, since it is where the owner starts one.
const USER_TABS: { label: string; param: string; optional?: boolean }[] = [
	{ label: "Overview", param: "overview" },
	{ label: "Games", param: "games" },
	{ label: "Screenshots", param: "screenshots", optional: true },
	{ label: "Articles", param: "articles", optional: true },
	{ label: "Stats", param: "stats" },
	{ label: "Achievements", param: "achievements", optional: true },
];

// A tournament's views, in the order TournamentViewTabs renders them. Each is
// its own route under the [slug] layout, so we navigate by URL. Videos is in
// the toggle only when the tournament has a playlist, and Predictions only
// during the championship or on a complete tournament someone predicted. Both
// routes still answer a direct visit, with an empty archive or leaderboard.
// They are `optional` for USER_TABS' reason: without the check, that empty
// state would be filed under the view.
//
// Matches is captured on its All view rather than its default, Upcoming.
// Stats opens on its Matches category, a table. Players is captured instead,
// because its charts sit in CHART_GRID_CLASS, which the wide breakpoints change.
const TOURNAMENT_VIEWS: { label: string; path: string; optional?: boolean }[] =
	[
		{ label: "Overview", path: "" },
		{ label: "Matches", path: "/matches?view=all" },
		{ label: "Stats", path: "/stats?category=players" },
		{ label: "Videos", path: "/videos", optional: true },
		{ label: "Predictions", path: "/predictions", optional: true },
	];

// /admin's tabs, in the order its Tabs.List renders them. Clicked rather than
// navigated to, because the page holds the selection in client state
// (`activeTab`) and never puts it in the URL — the game-detail shape. None is
// conditional: the whole page is behind the site-admin gate that the capture
// itself is gated on.
const ADMIN_TABS = [
	"Reparse",
	"Featured",
	"Ratings",
	"Screenshots",
	"Articles",
	"Health",
];

// Redirect-only routes — verified (not screenshotted). `note` documents the
// intended destination.
const REDIRECT_ROUTES = [
	{
		route: "/dashboard",
		note: "→ /users/[id] (signed in) · 401 sign-in card (anon)",
	},
	{ route: "/auth/callback", note: "OAuth landing (not renderable)" },
];

// The home page's cold-start branches. Every home feed degrades to an empty
// list on failure (see +page.ts), and +page.svelte reshapes around what's
// left: with no videos and no articles the Videos and articles panel drops;
// with no starred screenshots the Screenshots panel drops; with no public games
// and none of the viewer's own, the Recent games panel swaps in its empty-state
// copy. Live local feeds never produce any of that, so we stub the endpoints
// backing them.
const COLD_HOME_FEEDS: HomeState["stubs"] = {
	"**/v1/creator-videos*": { videos: [] },
	"**/v1/tournament-videos*": { videos: [] },
	"**/v1/featured-videos*": { videos: [] },
	"**/v1/featured-screenshots*": { screenshots: [] },
	"**/v1/articles*": { articles: [] },
};
// A signed-in viewer with no games, which also brings up the upload prompt.
const NO_OWN_GAMES: HomeState["stubs"] = {
	"**/v1/users/me/latest-public-game*": { latest: null },
	"**/v1/games/browse*": { games: [], total: 0, page_size: 20 },
};
const COLD_GAME_FEED: HomeState["stubs"] = {
	"**/v1/games/public-recent*": { games: [] },
	...NO_OWN_GAMES,
};

// The Worker's answer to a request, changed for the signed-in user.
type Rewrite = (real: unknown, authUserId: string) => unknown;

// Variants of home, in capture order. `stubs` maps a URL glob to the JSON body
// its route handler answers with, or to a Rewrite of the real one.
interface HomeState {
	key: string;
	title: string;
	stubs: Record<string, object | Rewrite>;
}
const HOME_COLD_STATES: HomeState[] = [
	{ key: "cold-feed", title: "Cold feed", stubs: COLD_HOME_FEEDS },
	{
		key: "cold-start",
		title: "Cold start",
		stubs: { ...COLD_HOME_FEEDS, ...COLD_GAME_FEED },
	},
];

// Gives the signed-in user a seat in one of the tournament's matches and makes
// that match pending, so home shows their next match whoever they are and
// however far the tournament has got.
const seatInPendingMatch: Rewrite = (real, authUserId) => {
	const page = real as TournamentPage;
	const twoSided = page.matches.filter((m) => m.slot_b_id !== null);
	const match = twoSided.find((m) => m.status === "pending") ?? twoSided.at(-1);
	if (!match) return page;
	match.status = "pending";
	match.winner_slot_id = null;
	match.slot_a_user_id = authUserId;
	const seats = [
		...page.standings.divisions.A.standings,
		...page.standings.divisions.B.standings,
		...page.bracket.slots,
	];
	for (const seat of seats) {
		if (seat.slot_id === match.slot_a_id) seat.user_id = authUserId;
		else if (seat.user_id === authUserId) seat.user_id = null;
	}
	return page;
};

// What home shows a signed-in viewer in a state the local user may not be in.
const HOME_VIEWER_STATES: HomeState[] = [
	{
		key: "next-match",
		title: "Next match",
		stubs: { "**/v1/tournaments/*/page*": seatInPendingMatch },
	},
	{
		// The upload prompt. A phone doesn't show it.
		key: "no-games",
		title: "No games",
		stubs: NO_OWN_GAMES,
	},
];

function slug(s: string): string {
	return String(s)
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "");
}

// What capturing one screen came to: its shot, or why it has none.
type Outcome = { buf: Buffer } | { error: string };

// Runs one screen's capture and turns a throw into that screen's error. A
// Playwright timeout would otherwise reject its pass, and with it the run.
async function attempt<T>(
	capture: () => Promise<T>,
): Promise<T | { error: string }> {
	try {
		return await capture();
	} catch (e: unknown) {
		const msg = e instanceof Error ? e.message : String(e);
		return { error: `Capture failed: ${msg}` };
	}
}

// --- Per-screen capture --------------------------------------------------
//
// `id` doubles as the file-stem and the manifest key:
//   {pass}__{page}            single-shot pages
//   {pass}__{page}__{tab}     tabbed pages

interface SingleSpec {
	id: string;
	pass: Pass;
	page: PageKey;
	tab: string | null;
	title: string;
	route: string;
	state: string;
	// Appended to the status/landing detail when the page doesn't render.
	errorHint: string;
}

// Single full-page shot. A non-OK status or a redirect away from the
// requested path becomes an error. A gated page answers 401 with the sign-in
// card. A redirect answers 200 on the page it lands on, so the path is checked
// as well as the status.
async function captureSingle(
	page: Page,
	baseUrl: string,
	spec: SingleSpec,
): Promise<CaptureRecord> {
	const { errorHint, ...rec } = spec;
	const expectedPath = spec.route.split("?")[0];
	const outcome = await attempt(async (): Promise<Outcome> => {
		const resp = await page.goto(`${baseUrl}${spec.route}`, {
			waitUntil: "load",
		});
		const landedPath = new URL(page.url()).pathname;
		if (!resp || !resp.ok() || landedPath !== expectedPath) {
			return {
				error: `${errorHint} (status ${
					resp ? resp.status() : "none"
				}, landed ${landedPath})`,
			};
		}
		await settle(page);
		return { buf: await shootFullLength(page) };
	});
	return { ...rec, ...outcome };
}

// Home, with one or more of its reads stubbed. Yields one record.
//
// SSR is on (src/routes/+layout.ts), so a fresh goto("/") runs +page.ts on the
// SvelteKit server and its fetches never touch the browser — out of reach of
// Playwright's route handlers. So we land on another route, install the stubs,
// then click the header wordmark: that client-side navigation re-runs the same
// load in the browser, where the handlers do apply. Same component off the same
// data shape, so the render matches what a cold SSR load would produce.
async function captureHomeState(
	page: Page,
	baseUrl: string,
	pass: Pass,
	ids: ReviewIds,
	homeState: HomeState,
	authState: string,
): Promise<CaptureRecord> {
	const spec = {
		pass,
		page: "home" as const,
		id: `${pass}__home__${homeState.key}`,
		tab: homeState.title,
		title: homeState.title,
		route: "/",
		state: authState,
	};

	const outcome = await attempt(async (): Promise<Outcome> => {
		// Any route but / — clicking the wordmark while already home is a no-op,
		// and the load would never re-run. Game detail renders in both passes.
		await page.goto(`${baseUrl}/games/${ids.gameId}`, { waitUntil: "load" });
		// Settle before clicking: `load` fires before SvelteKit has hydrated, and
		// a click on an unhydrated link is a native document navigation — which
		// server-renders / and runs the load out of the browser's reach, so the
		// stubs below never apply and the shot is a duplicate of warm home.
		await settle(page);

		const patterns = Object.keys(homeState.stubs);
		for (const pattern of patterns) {
			const stub = homeState.stubs[pattern];
			await page.route(pattern, async (route) => {
				const body =
					typeof stub === "function"
						? (stub as Rewrite)(
								await (await route.fetch()).json(),
								ids.authUserId,
							)
						: stub;
				await route.fulfill({
					status: 200,
					contentType: "application/json",
					// The client calls the Worker cross-origin with
					// `credentials: "include"` (api-cloud's request()), so a
					// fulfilled response still has to clear CORS — and a
					// credentialed request rejects a wildcard origin, so echo the
					// one that was sent.
					headers: {
						"access-control-allow-origin":
							route.request().headers()["origin"] ?? baseUrl,
						"access-control-allow-credentials": "true",
					},
					body: JSON.stringify(body),
				});
			});
		}

		try {
			const wordmark = page.getByRole("link", { name: "Per Ankh — home" });
			if ((await wordmark.count()) === 0) {
				return {
					error: "Header wordmark not found — can't reach / client-side.",
				};
			}
			await wordmark.first().click();
			await page.waitForURL((u) => u.pathname === "/", { timeout: 10_000 });
			await settle(page);
			return { buf: await shootFullLength(page) };
		} finally {
			// Handlers are per-page and this page is reused by the next capture.
			for (const pattern of patterns) await page.unroute(pattern);
		}
	});
	return { ...spec, ...outcome };
}

// One tab of a tab bar, selected by its trigger and shot.
async function shootTab(page: Page, label: string): Promise<Outcome> {
	const tab = page.getByRole("tab", { name: label, exact: true });
	if ((await tab.count()) === 0) return { error: "Tab not found" };
	await tab.click();
	await settle(page);
	return { buf: await shootFullLength(page) };
}

// Waits until no dialog is left in the page. A dialog can lose its name before
// it unmounts, so a wait for the named one can end while it still covers the
// page.
async function dialogsGone(page: Page): Promise<void> {
	await page
		.getByRole("dialog")
		.waitFor({ state: "detached", timeout: 10_000 });
}

// One game tab on a phone, where the analysis view lists the tabs in place of
// the tab bar. A row opens its tab full screen, in a dialog named for it. The
// tab is shot there, and the dialog's Back button closes it for the next row.
async function shootPhoneTab(page: Page, label: string): Promise<Outcome> {
	const row = page
		.getByRole("navigation", { name: "Analysis" })
		.getByRole("button", { name: label, exact: true });
	if ((await row.count()) === 0) return { error: "Tab not found" };
	await row.click();
	const dialog = page.getByRole("dialog", { name: label, exact: true });
	try {
		await dialog.waitFor({ state: "visible", timeout: 10_000 });
		await settle(page);
		const buf = await shootFullLength(page);
		await dialog.getByRole("button", { name: "Back", exact: true }).click();
		await dialogsGone(page);
		return { buf };
	} finally {
		// A dialog a failed step leaves open covers the list, and every later
		// row's click would wait out its timeout. The row opened it as a
		// history entry, so the browser's Back closes it.
		if ((await page.getByRole("dialog").count()) > 0) {
			await page.goBack();
			await dialogsGone(page);
		}
	}
}

// The "Find in this game" dialog with `query` typed, or as it opens when that
// is empty. On a phone it fills the screen and is shot at full length.
async function shootFind(
	page: Page,
	query: string,
	phone: boolean,
): Promise<Outcome> {
	await page
		.getByRole("button", { name: "Find in this game", exact: true })
		.first()
		.click();
	const dialog = page.getByRole("dialog", {
		name: "Find in this game",
		exact: true,
	});
	try {
		await dialog.waitFor({ state: "visible", timeout: 10_000 });
		if (query !== "") await dialog.getByRole("combobox").fill(query);
		await settle(page);
		return { buf: await (phone ? shootFullLength(page) : shoot(page)) };
	} finally {
		if ((await page.getByRole("dialog").count()) > 0) {
			await page.keyboard.press("Escape");
			await dialogsGone(page);
		}
	}
}

// The slim bar that pins once the tabs scroll away. Shot at the breakpoint's
// own height, because a taller viewport would bring the tabs back. Economy is
// long enough to scroll them away on every display.
async function shootPinnedBar(page: Page): Promise<Outcome> {
	await page.getByRole("tab", { name: "Economy", exact: true }).click();
	await settle(page);
	await page.getByRole("tabpanel").evaluate((el) => el.scrollIntoView());
	await page
		.getByLabel("Analysis tab", { exact: true })
		.waitFor({ state: "visible", timeout: 10_000 });
	return { buf: await shoot(page) };
}

// The Find dialog's three states. Every game has a Military tab to match.
const FIND_STATES = [
	{ label: "Find", query: "" },
	{ label: "Find matches", query: "military" },
	{ label: "Find no matches", query: "zzzz" },
];

// Game detail — open every tab, then the Find dialog. Yields one record per tab
// present and per state of the dialog. A phone adds the recap the tabs are
// listed under, and any other display adds the pinned bar.
async function captureGameDetail(
	page: Page,
	baseUrl: string,
	pass: Pass,
	gameId: string,
	state: string,
	phone: boolean,
): Promise<CaptureRecord[]> {
	const route = `/games/${gameId}`;
	const base = { pass, page: "game-detail" as const, route, state };
	const whole = {
		...base,
		id: `${pass}__game-detail`,
		tab: null,
		title: "Game detail",
	};
	const tabs = phone
		? page.getByRole("navigation", { name: "Analysis" })
		: page.getByRole("tab", { name: "Overview" });
	const unavailable = await attempt(async () => {
		const resp = await page.goto(`${baseUrl}${route}`, { waitUntil: "load" });
		const tabsAppeared = await tabs
			.waitFor({ state: "visible", timeout: 10_000 })
			.then(() => true)
			.catch(() => false);
		return !resp || !resp.ok() || !tabsAppeared
			? { error: "Tabs never appeared — game may be private or missing." }
			: null;
	});
	if (unavailable) return [{ ...whole, ...unavailable }];

	// A click does nothing until the page has hydrated.
	await settle(page);
	const recs: CaptureRecord[] = [];
	// No tab's shot shows a phone's recap: each tab opens over it.
	if (phone) {
		recs.push({
			...whole,
			...(await attempt(async (): Promise<Outcome> => ({
				buf: await shootFullLength(page),
			}))),
		});
	}
	for (const { label } of GAME_TABS) {
		recs.push({
			...base,
			id: `${pass}__game-detail__${slug(label)}`,
			tab: label,
			title: label,
			...(await attempt(() =>
				phone ? shootPhoneTab(page, label) : shootTab(page, label),
			)),
		});
	}
	for (const { label, query } of FIND_STATES) {
		recs.push({
			...base,
			id: `${pass}__game-detail__${slug(label)}`,
			tab: label,
			title: label,
			...(await attempt(() => shootFind(page, query, phone))),
		});
	}
	if (!phone) {
		recs.push({
			...base,
			id: `${pass}__game-detail__pinned-bar`,
			tab: "Pinned bar",
			title: "Pinned bar",
			...(await attempt(() => shootPinnedBar(page))),
		});
	}
	return recs;
}

// The game's other view (/games/[id]/map): the map under its chrome, one shot.
// The chrome's lightboxes and the city popover are interaction states this
// walkthrough doesn't drive, so what's captured is the view as it opens.
async function captureGameMap(
	page: Page,
	baseUrl: string,
	pass: Pass,
	gameId: string,
	state: string,
): Promise<CaptureRecord> {
	return captureSingle(page, baseUrl, {
		id: `${pass}__game-map`,
		pass,
		page: "game-map",
		tab: null,
		title: "Map view",
		route: `/games/${gameId}/map`,
		state,
		errorHint: "Map view failed — game may be private or missing",
	});
}

// The game's third view (/games/[id]/screenshots): a panel per screenshot,
// one shot. Captured in both passes like the map view, because the picture is
// not all that differs between them — the gallery's delete control renders for
// the owner and its star for an admin, and the anonymous shot has neither.
//
// Captured on the game the run found a screenshot on rather than on the walked
// one, which is why the route is threaded in rather than taken from ids.gameId.
async function captureGameScreenshots(
	page: Page,
	baseUrl: string,
	pass: Pass,
	gameId: string,
	state: string,
): Promise<CaptureRecord> {
	return captureSingle(page, baseUrl, {
		id: `${pass}__game-screenshots`,
		pass,
		page: "game-screenshots",
		tab: null,
		title: "Screenshots view",
		route: `/games/${gameId}/screenshots`,
		state,
		errorHint: "Screenshots view failed — game may be private or missing",
	});
}

// A published article's page, one shot, in both passes. What differs between
// them is the controls under the title: the author's Edit link, an admin's
// star and Take down button, and the Report button for everyone else signed
// in.
async function captureArticlePage(
	page: Page,
	baseUrl: string,
	pass: Pass,
	slug: string,
	state: string,
): Promise<CaptureRecord> {
	return captureSingle(page, baseUrl, {
		id: `${pass}__article`,
		pass,
		page: "article",
		tab: null,
		title: "Article",
		route: `/articles/${slug}`,
		state,
		errorHint: "Article page failed — article may have been taken down",
	});
}

// The players board, one shot, in both passes. It opens on the current
// season. The signed-in viewer also gets their own card above the board, and
// their row marked when they are on it.
async function capturePlayers(
	page: Page,
	baseUrl: string,
	pass: Pass,
	state: string,
): Promise<CaptureRecord> {
	return captureSingle(page, baseUrl, {
		id: `${pass}__players`,
		pass,
		page: "players",
		tab: null,
		title: "Players",
		route: "/players",
		state,
		errorHint: "Players failed",
	});
}

// The games list, one shot, in both passes. The signed-in viewer also gets the
// Everyone/Yours switch above the list.
async function captureGames(
	page: Page,
	baseUrl: string,
	pass: Pass,
	state: string,
): Promise<CaptureRecord> {
	return captureSingle(page, baseUrl, {
		id: `${pass}__games`,
		pass,
		page: "games",
		tab: null,
		title: "Games",
		route: "/games",
		state,
		errorHint: "Games failed",
	});
}

// User profile — URL-driven tabs (?tab=…). Yields one record per tab.
async function captureUserProfile(
	page: Page,
	baseUrl: string,
	pass: Pass,
	userId: string,
	state: string,
): Promise<CaptureRecord[]> {
	const route = `/users/${userId}`;
	const base = { pass, page: "user-profile" as const, state };
	const recs: CaptureRecord[] = [];
	for (const { label, param, optional } of USER_TABS) {
		const url = `${route}?tab=${param}`;
		// Null when the profile lacks this optional tab.
		const outcome = await attempt(async (): Promise<Outcome | null> => {
			const resp = await page.goto(`${baseUrl}${url}`, { waitUntil: "load" });
			const ready = await page
				.getByRole("tab", { name: "Overview" })
				.waitFor({ state: "visible", timeout: 10_000 })
				.then(() => true)
				.catch(() => false);
			if (ready && optional) {
				const trigger = page.getByRole("tab", { name: label, exact: true });
				if ((await trigger.count()) === 0) return null;
			}
			if (!resp || !resp.ok() || !ready) {
				return {
					error:
						"Profile tabs never appeared — page may have answered with the sign-in card.",
				};
			}
			await settle(page);
			return { buf: await shootFullLength(page) };
		});
		if (outcome) {
			recs.push({
				...base,
				id: `${pass}__user-profile__${param}`,
				tab: label,
				route: url,
				title: label,
				...outcome,
			});
		}
	}
	return recs;
}

// Tournament detail — one record per view. The views are URL-driven like the
// profile's tabs. Readiness is the view toggle in the [slug] layout's header,
// which every view renders.
async function captureTournament(
	page: Page,
	baseUrl: string,
	pass: Pass,
	tournamentSlug: string,
	state: string,
): Promise<CaptureRecord[]> {
	const base = { pass, page: "tournament-detail" as const, state };
	const recs: CaptureRecord[] = [];
	for (const { label, path, optional } of TOURNAMENT_VIEWS) {
		const route = `/tournaments/${tournamentSlug}${path}`;
		// Null when the tournament lacks this optional view.
		const outcome = await attempt(async (): Promise<Outcome | null> => {
			const resp = await page.goto(`${baseUrl}${route}`, {
				waitUntil: "load",
			});
			const landedPath = new URL(page.url()).pathname;
			const views = page.getByRole("navigation", { name: "Tournament views" });
			const ready = await views
				.waitFor({ state: "visible", timeout: 10_000 })
				.then(() => true)
				.catch(() => false);
			if (ready && optional) {
				const link = views.getByRole("link", { name: label, exact: true });
				if ((await link.count()) === 0) return null;
			}
			if (!resp || !resp.ok() || !ready || landedPath !== route.split("?")[0]) {
				return {
					error: `Tournament ${label} unavailable (beta gate or missing) (status ${
						resp ? resp.status() : "none"
					}, landed ${landedPath})`,
				};
			}
			await settle(page);
			return { buf: await shootFullLength(page) };
		});
		if (outcome) {
			recs.push({
				...base,
				id: `${pass}__tournament-detail__${slug(label)}`,
				tab: label,
				route,
				title: label,
				...outcome,
			});
		}
	}
	return recs;
}

// /admin — click through every tab. Yields one record per tab. Same shape as
// game detail, for the same reason: the tabs are different jobs on one page
// rather than one view, so a single shot of whichever one happens to be active
// leaves the others unreviewed.
async function captureAdmin(
	page: Page,
	baseUrl: string,
	pass: Pass,
): Promise<CaptureRecord[]> {
	const route = "/admin";
	const base = { pass, page: "admin" as const, route, state: "admin" };
	const unavailable = await attempt(async () => {
		const resp = await page.goto(`${baseUrl}${route}`, { waitUntil: "load" });
		const landedPath = new URL(page.url()).pathname;
		return !resp || !resp.ok() || landedPath !== route
			? {
					error:
						"Admin page unavailable — auth user is not the local admin " +
						`(status ${resp ? resp.status() : "none"}, landed ${landedPath})`,
				}
			: null;
	});
	if (unavailable) {
		return [
			{
				...base,
				id: `${pass}__admin`,
				tab: null,
				title: "Admin",
				...unavailable,
			},
		];
	}

	const recs: CaptureRecord[] = [];
	for (const label of ADMIN_TABS) {
		recs.push({
			...base,
			id: `${pass}__admin__${slug(label)}`,
			tab: label,
			title: label,
			...(await attempt(() => shootTab(page, label))),
		});
	}
	return recs;
}

// Verify the redirect-only routes 30x rather than render. One text record.
async function captureRedirects(
	page: Page,
	baseUrl: string,
	pass: Pass,
): Promise<CaptureRecord> {
	const lines: string[] = [];
	for (const { route, note } of REDIRECT_ROUTES) {
		try {
			await page.goto(`${baseUrl}${route}`, { waitUntil: "load" });
			lines.push(`${route} → ${new URL(page.url()).pathname}  (${note})`);
		} catch (e: unknown) {
			const msg = e instanceof Error ? e.message : String(e);
			lines.push(`${route} → error: ${msg}`);
		}
	}
	return {
		pass,
		page: "redirects",
		id: `${pass}__redirects`,
		tab: null,
		title: "Redirect routes",
		route: "(verification)",
		state: "—",
		note: lines.join("\n"),
	};
}

// Whether a run scoped by `--page` to `only` captures `page`. Null is the
// whole walk.
function inScope(only: PageKey | null, page: PageKey): boolean {
	return only == null || only === page;
}

// Run the anonymous pass at the current viewport. Returns records. `only`
// scopes the pass to one page; a page this pass doesn't walk yields nothing.
// `phone` is the breakpoint's, since game detail lays its tabs out
// differently on a phone.
export async function captureAnon(
	page: Page,
	baseUrl: string,
	ids: ReviewIds,
	only: PageKey | null,
	phone: boolean,
): Promise<CaptureRecord[]> {
	const recs: CaptureRecord[] = [];
	if (inScope(only, "home")) {
		recs.push(
			await captureSingle(page, baseUrl, {
				id: "anon__home",
				pass: "anon",
				page: "home",
				tab: null,
				title: "Home",
				route: "/",
				state: "visitor",
				errorHint: "Home failed",
			}),
		);
		for (const coldState of HOME_COLD_STATES) {
			recs.push(
				await captureHomeState(
					page,
					baseUrl,
					"anon",
					ids,
					coldState,
					"visitor",
				),
			);
		}
	}
	if (inScope(only, "games")) {
		recs.push(await captureGames(page, baseUrl, "anon", "visitor"));
	}
	if (inScope(only, "game-detail")) {
		recs.push(
			...(await captureGameDetail(
				page,
				baseUrl,
				"anon",
				ids.gameId,
				"visitor",
				phone,
			)),
		);
	}
	if (inScope(only, "game-map")) {
		recs.push(
			await captureGameMap(page, baseUrl, "anon", ids.gameId, "visitor"),
		);
	}
	if (ids.screenshotGameId && inScope(only, "game-screenshots")) {
		recs.push(
			await captureGameScreenshots(
				page,
				baseUrl,
				"anon",
				ids.screenshotGameId,
				"visitor",
			),
		);
	}
	if (inScope(only, "user-profile")) {
		recs.push(
			...(await captureUserProfile(
				page,
				baseUrl,
				"anon",
				ids.userId,
				"visitor",
			)),
		);
	}
	if (ids.articleSlug && inScope(only, "article")) {
		recs.push(
			await captureArticlePage(
				page,
				baseUrl,
				"anon",
				ids.articleSlug,
				"visitor",
			),
		);
	}
	if (inScope(only, "players")) {
		recs.push(await capturePlayers(page, baseUrl, "anon", "visitor"));
	}
	return recs;
}

export interface AuthOpts {
	isAdmin: boolean;
	tournamentSlug: string | null;
	// Whether the signed-in user owns the game being walked. The signed-in
	// pass defaults to the local admin while the game is picked at random, so
	// the two need not coincide — and the owner-only controls on game detail
	// render only when they do.
	ownsGame: boolean;
	// The same question for the game the screenshots view is captured on, which
	// is a second game: the gallery's delete control is the owner's.
	ownsScreenshotGame: boolean;
	// Whether the signed-in user wrote the article the article page is captured on:
	// the author gets an Edit link where everyone else gets Report.
	ownsArticle: boolean;
}

// Run the signed-in pass at the current viewport. Returns records. `only`
// and `phone` are as for captureAnon.
export async function captureAuth(
	page: Page,
	baseUrl: string,
	ids: ReviewIds,
	only: PageKey | null,
	phone: boolean,
	opts: AuthOpts,
): Promise<CaptureRecord[]> {
	const recs: CaptureRecord[] = [];
	if (inScope(only, "home")) {
		recs.push(
			await captureSingle(page, baseUrl, {
				id: "auth__home",
				pass: "auth",
				page: "home",
				tab: null,
				title: "Home",
				route: "/",
				state: "signed in",
				errorHint: "Home failed",
			}),
		);
		for (const homeState of [...HOME_COLD_STATES, ...HOME_VIEWER_STATES]) {
			recs.push(
				await captureHomeState(
					page,
					baseUrl,
					"auth",
					ids,
					homeState,
					"signed in",
				),
			);
		}
	}
	if (inScope(only, "user-profile")) {
		recs.push(
			...(await captureUserProfile(
				page,
				baseUrl,
				"auth",
				ids.authUserId,
				"owner",
			)),
		);
	}
	if (inScope(only, "account")) {
		recs.push(
			await captureSingle(page, baseUrl, {
				id: "auth__account",
				pass: "auth",
				page: "account",
				tab: null,
				title: "Account",
				route: "/account",
				state: "owner",
				errorHint: "Account gated — session may not have been picked up",
			}),
		);
	}
	if (inScope(only, "games")) {
		recs.push(await captureGames(page, baseUrl, "auth", "signed in"));
	}
	if (inScope(only, "game-detail")) {
		recs.push(
			...(await captureGameDetail(
				page,
				baseUrl,
				"auth",
				ids.gameId,
				opts.ownsGame ? "owner" : "signed in",
				phone,
			)),
		);
	}
	if (inScope(only, "game-map")) {
		recs.push(
			await captureGameMap(
				page,
				baseUrl,
				"auth",
				ids.gameId,
				opts.ownsGame ? "owner" : "signed in",
			),
		);
	}
	if (ids.screenshotGameId && inScope(only, "game-screenshots")) {
		recs.push(
			await captureGameScreenshots(
				page,
				baseUrl,
				"auth",
				ids.screenshotGameId,
				opts.ownsScreenshotGame ? "owner" : "signed in",
			),
		);
	}
	if (ids.articleSlug && inScope(only, "article")) {
		recs.push(
			await captureArticlePage(
				page,
				baseUrl,
				"auth",
				ids.articleSlug,
				opts.ownsArticle ? "owner" : "signed in",
			),
		);
	}
	if (ids.ownArticleId && inScope(only, "article-editor")) {
		recs.push(
			await captureSingle(page, baseUrl, {
				id: "auth__article-editor",
				pass: "auth",
				page: "article-editor",
				tab: null,
				title: "Article editor",
				route: `/articles/edit/${ids.ownArticleId}`,
				state: "owner",
				errorHint: "Article editor failed — the article may be gone",
			}),
		);
	}
	if (inScope(only, "challenges")) {
		recs.push(
			await captureSingle(page, baseUrl, {
				id: "auth__challenges",
				pass: "auth",
				page: "challenges",
				tab: null,
				title: "Challenge Maps",
				route: "/challenges",
				state: "signed in",
				errorHint: "Challenge list failed",
			}),
		);
	}
	if (ids.challengeNumber != null && inScope(only, "challenge")) {
		recs.push(
			await captureSingle(page, baseUrl, {
				id: "auth__challenge",
				pass: "auth",
				page: "challenge",
				tab: null,
				title: `Challenge #${ids.challengeNumber}`,
				route: `/challenges/${ids.challengeNumber}`,
				state: "signed in",
				errorHint: "Challenge page failed — the challenge may be gone",
			}),
		);
	}
	if (inScope(only, "stats")) {
		recs.push(
			await captureSingle(page, baseUrl, {
				id: "auth__stats",
				pass: "auth",
				page: "stats",
				tab: null,
				title: "Global Stats",
				route: "/stats",
				state: "signed in",
				errorHint: "Global stats failed — session may not have been picked up",
			}),
		);
	}
	if (inScope(only, "stats-explore")) {
		recs.push(
			await captureSingle(page, baseUrl, {
				id: "auth__stats-explore",
				pass: "auth",
				page: "stats-explore",
				tab: null,
				title: "Explore",
				route: "/stats/explore",
				state: "signed in",
				errorHint: "Explore failed — session may not have been picked up",
			}),
		);
	}
	if (inScope(only, "players")) {
		recs.push(await capturePlayers(page, baseUrl, "auth", "signed in"));
	}
	if (inScope(only, "tournaments")) {
		recs.push(
			await captureSingle(page, baseUrl, {
				id: "auth__tournaments",
				pass: "auth",
				page: "tournaments",
				tab: null,
				title: "Tournaments",
				route: "/tournaments",
				state: "signed in",
				errorHint: "Tournaments unavailable — likely the beta gate (404)",
			}),
		);
	}
	if (opts.tournamentSlug && inScope(only, "tournament-detail")) {
		recs.push(
			...(await captureTournament(
				page,
				baseUrl,
				"auth",
				opts.tournamentSlug,
				"signed in",
			)),
		);
	}
	if (inScope(only, "tournament-guide")) {
		recs.push(
			await captureSingle(page, baseUrl, {
				id: "auth__tournament-guide",
				pass: "auth",
				page: "tournament-guide",
				tab: null,
				title: "Tournament guide",
				route: "/tournaments/guide",
				state: "signed in",
				errorHint: "Tournament guide failed",
			}),
		);
	}
	if (opts.isAdmin && inScope(only, "admin")) {
		recs.push(...(await captureAdmin(page, baseUrl, "auth")));
	}
	if (inScope(only, "redirects")) {
		recs.push(await captureRedirects(page, baseUrl, "auth"));
	}
	return recs;
}
