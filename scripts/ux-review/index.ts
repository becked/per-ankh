// `./per-ankh ux-review` — capture a UX-review walkthrough of the app against
// the running dev server and emit a reviewable bundle at docs/ux-review/:
// separate per-shot JPGs, an interactive HTML viewer, a machine-readable
// manifest, and a README.
//
// Why a folder (not one inlined HTML): the bundle is consumed by both humans
// (open index.html) and a Claude Code reviewer. Claude's file reader renders
// standalone JPGs visually but can't pull an image out of a base64 data: URI
// embedded in HTML, and a multi-MB inlined file is unreadable to it. Separate
// files + manifest.json let the agent triage from the manifest, then read only
// the shots it cares about.
//
// The walkthrough runs across six viewports (mobile / tablet / tablet
// landscape / laptop / desktop / wide) and two auth states:
//
//   Anonymous  — the signed-out surface, walked on these routes: / , /games,
//                /games/[id] (every tab), /games/[id]/map,
//                /games/[id]/screenshots, /users/[user_id] (its tabs, plus
//                Screenshots and Articles on a profile that has them),
//                /articles/[slug], /players. A gated route answers 401 with the
//                sign-in card in place of the page. /challenges,
//                /challenges/[number] and /tournaments/guide are not gated,
//                and the signed-in pass captures them.
//
//   Signed in  — the same browser with a real session cookie minted for a
//                local user (the local ADMIN_DISCORD_ID user by default, so
//                the gated surfaces stay captured however the random game's
//                ownership falls). Unlocks the authenticated surface: / ,
//                /users/[user_id] (owner, Articles included), /account, /games,
//                /games/[id] and /games/[id]/map (owner only when that user
//                owns the game picked), /games/[id]/screenshots, /articles/[slug],
//                /articles/edit/[id] (when that user has an article),
//                /challenges, /challenges/[number] (when local D1 has a
//                challenge), /stats, /stats/explore, /players, /tournaments,
//                /tournaments/[slug] (Overview, Matches, Stats, and Videos
//                when the tournament has a playlist), /tournaments/guide,
//                /admin (every tab, when the auth user is the local
//                ADMIN_DISCORD_ID), plus a redirect-verification note for
//                /dashboard and /auth/callback.
//
// `--page KEY` scopes a run to one page's screens, in each pass that walks
// that page. KEY is the `page` manifest.json records for a screen and the
// middle of its shot filenames: `game-detail` is the game's tabs (and a
// phone's recap above them), `tournament-detail` the tournament's views. Only
// the capture is scoped: discovery still runs in full, so a scoped run has the
// same requirements as a full one. It replaces the bundle like any run, so the
// bundle then holds that page alone, and manifest.json records KEY as the
// bundle's `page`.
//
// Auth mechanism: a session is just a `session` cookie carrying an opaque
// token mapping in SESSIONS_KV to {user_id, discord_username} (see
// cloud/src/session.ts). We mint one in the local *preview* KV namespace
// (what `wrangler dev --local` binds KV to) and inject the cookie into a
// Playwright context. The dev server's :1420 (SSR) and :8787 (Worker) are
// same-site, so one Lax cookie on the base URL's host reaches both SSR loads
// and client → Worker fetches. No OAuth round-trip (not drivable headless).
// The minted key is deleted on exit.
//
// Requirements:
//   1. The local dev server is up (`./per-ankh dev` — http://localhost:1420).
//   2. A public game whose blob is present in local R2. By default the run
//      discovers one (wrangler --local, no prod access); override with
//      --game-id / --user-id / --auth-user-id. The screenshots view needs a
//      second such game that also holds a screenshot, which is discovered the
//      same way and simply absent from the bundle when local D1 has none. The
//      article page needs a published article, and is absent the same way.

import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { chromium } from "playwright";

import { setTarget } from "../admin/wrangler";
import { flagNonEmptyString, flagString, parseFlags } from "../lib/cli";
import { info, ok } from "../lib/format";
import { mapLimit } from "../lib/map-limit";
import { contextOptions } from "../lib/page-capture";
import { BREAKPOINTS, captureAnon, captureAuth } from "./capture";
import {
	deleteLocalSession,
	discoverChallengeNumber,
	discoverGame,
	discoverArticle,
	discoverScreenshotGame,
	discoverTournamentSlug,
	lookupAdminUserId,
	lookupAuthUser,
	lookupGameOwner,
	lookupOwnArticleId,
	mintLocalSession,
	sessionCookie,
} from "./discover";
import { PAGE_LABELS, renderIndexHtml, renderReadme } from "./render";
import type { CaptureRecord, PageKey, ReviewIds, Screen } from "./types";

const DEFAULT_BASE_URL = "http://localhost:1420";

// Resolved against the cwd, which is the repo root — ./per-ankh only runs
// from there, since tsx resolves the tsconfig path aliases the CLI's other
// command modules import against the cwd.
const OUT_DIR = path.resolve("docs", "ux-review");
const SHOTS_DIR = path.join(OUT_DIR, "shots");

// The files emitted alongside shots/. Named so the clear before writing can
// remove exactly these and leave a hand-written file in the directory alone.
// Git does not track the directory, so such a file is local to one checkout.
const GENERATED_FILES = ["manifest.json", "README.md", "index.html"];

const KNOWN_FLAGS = new Set([
	"base-url",
	"game-id",
	"user-id",
	"auth-user-id",
	"page",
	"help",
]);

const PAGE_KEYS = Object.keys(PAGE_LABELS) as PageKey[];

// The --page values for the help text, wrapped to sit under the flag's
// description.
function pageKeyHelpLines(): string[] {
	const indent = " ".repeat(22);
	const lines: string[] = [];
	let line = "";
	for (const key of PAGE_KEYS) {
		const next = line === "" ? key : `${line}, ${key}`;
		if (indent.length + next.length > 76 && line !== "") {
			lines.push(`${indent}${line},`);
			line = key;
		} else {
			line = next;
		}
	}
	lines.push(`${indent}${line}`);
	return lines;
}

function printHelp(): void {
	process.stdout.write(
		[
			"per-ankh ux-review — capture the UX-review bundle into docs/ux-review/",
			"",
			"Usage:",
			"  ./per-ankh ux-review [--base-url URL] [--game-id ID] [--user-id ID]",
			"                       [--auth-user-id ID] [--page KEY]",
			"",
			"Walks six breakpoints (mobile/tablet/tablet landscape/laptop/desktop/wide)",
			"across an anonymous and a signed-in pass, writing shots/, manifest.json,",
			"README.md and index.html.",
			"Reads local D1/R2/KV only (wrangler --local); never touches production.",
			"",
			"Flags:",
			"  --base-url URL      Dev server origin (default: " +
				DEFAULT_BASE_URL +
				")",
			"  --game-id ID        Pin the game whose detail tabs are walked",
			"                      (default: a random public game whose blob is",
			"                      present in local R2)",
			"  --user-id ID        Pin the publicly-viewed profile",
			"                      (default: the game's owner)",
			"  --auth-user-id ID   Pin the user the signed-in pass runs as",
			"                      (default: the local ADMIN_DISCORD_ID user, else",
			"                      --user-id). /admin and /tournaments are captured",
			"                      only when that user clears their gates.",
			"  --page KEY          Capture one page's screens only, in each pass",
			"                      that walks it. KEY is one of:",
			...pageKeyHelpLines(),
			"  --help              Show this help",
			"",
			"Preconditions:",
			"  - `./per-ankh dev` is running (Worker :8787 + SvelteKit :1420)",
			"  - local D1 has a public game whose blob is in local R2",
			"",
		].join("\n"),
	);
}

export async function main(argv: string[]): Promise<void> {
	const { positional, flags } = parseFlags(argv);
	if (flags.help === true) {
		printHelp();
		return;
	}
	for (const name of Object.keys(flags)) {
		if (!KNOWN_FLAGS.has(name)) throw new Error(`Unknown flag: --${name}`);
	}
	if (positional.length > 0) {
		throw new Error(`Unexpected argument: ${positional[0]}`);
	}

	const baseUrl = flagString(flags, "base-url") ?? DEFAULT_BASE_URL;
	const gameIdArg = flagString(flags, "game-id");
	const userIdArg = flagString(flags, "user-id");
	const authUserIdArg = flagString(flags, "auth-user-id");
	const pageArg = flagNonEmptyString(
		flags,
		"page",
		`a key, one of: ${PAGE_KEYS.join(", ")}`,
	);
	if (pageArg != null && !PAGE_KEYS.includes(pageArg as PageKey)) {
		throw new Error(
			`--page must be one of: ${PAGE_KEYS.join(", ")} — got "${pageArg}"`,
		);
	}
	const only = (pageArg as PageKey | undefined) ?? null;

	// Everything this command reads lives in the local .wrangler state. The
	// admin wrangler wrapper defaults to prod, so pin the target before the
	// first query.
	setTarget("local");

	// Each lookup is a wrangler spawn, and the spawn is most of its cost, so
	// the lookups run together: these first, then the two that need the
	// signed-in user.
	if (!gameIdArg) {
		info("Discovering a public game whose blob is present in local R2…");
	}
	info("Looking for a public game that holds a screenshot…");
	info("Looking for a published article…");
	info("Looking for a challenge…");
	const [
		game,
		adminUserId,
		tournamentSlug,
		screenshotGame,
		article,
		challengeNumber,
	] = await Promise.all([
		gameIdArg
			? lookupGameOwner(gameIdArg).then((user_id) => ({
					game_id: gameIdArg,
					user_id,
				}))
			: discoverGame(),
		authUserIdArg ? null : lookupAdminUserId(),
		discoverTournamentSlug(),
		// A second game, for the screenshots view alone: the walked game is
		// random and almost never has a screenshot, so that view would
		// otherwise be captured empty every run.
		discoverScreenshotGame(),
		discoverArticle(),
		discoverChallengeNumber(),
	]);
	const gameId = game.game_id;
	const gameOwnerId = game.user_id;
	// The publicly-viewed profile is the game's owner unless pinned, so the
	// anonymous pass shows the profile behind the game it just walked.
	const userId = userIdArg ?? gameOwnerId;

	// The signed-in pass runs as the local admin unless pinned. The game is
	// picked at random and most public games are not the admin's, so tying
	// the session to the game's owner instead would drop /admin and the
	// tournament beta gate from nearly every bundle. Falls back to the
	// profile user where the checkout has no local admin.
	const authUserId = authUserIdArg ?? adminUserId ?? userId;
	const [{ discordUsername, isAdmin }, ownArticleId] = await Promise.all([
		lookupAuthUser(authUserId),
		lookupOwnArticleId(authUserId),
	]);
	const ids: ReviewIds = {
		gameId,
		userId,
		authUserId,
		authLabel: discordUsername || null,
		screenshotGameId: screenshotGame?.game_id ?? null,
		articleSlug: article?.slug ?? null,
		ownArticleId,
		challengeNumber,
	};
	const ownsGame = authUserId === gameOwnerId;
	const ownsScreenshotGame = screenshotGame?.user_id === authUserId;
	const ownsArticle = article?.user_id === authUserId;
	info(
		`game_id=${gameId}  user_id=${userId}  auth_user_id=${authUserId}` +
			` (${discordUsername}${isAdmin ? ", admin" : ""}` +
			// Whether game detail is captured in owner state or as a signed-in
			// visitor is the one thing the identities decide that isn't visible
			// from the ids themselves.
			`${ownsGame ? ", owns game" : ", not the game's owner"})`,
	);
	info(
		screenshotGame
			? `screenshots view on game_id=${screenshotGame.game_id}` +
					`${ownsScreenshotGame ? " (owned)" : ""}`
			: "No local game holds a visible screenshot — screenshots view skipped.",
	);
	info(
		(article
			? `article page on /articles/${article.slug}${ownsArticle ? " (owned)" : ""}`
			: "No published article in local D1 — article page skipped.") +
			(ownArticleId
				? `; editor on article_id=${ownArticleId}`
				: "; the signed-in user has no article — editor skipped."),
	);
	info(
		challengeNumber != null
			? `challenge page on /challenges/${challengeNumber}`
			: "No challenge in local D1 — challenge page skipped.",
	);

	info("Minting local session…");
	const token = await mintLocalSession(authUserId, discordUsername);

	// First writer (the first breakpoint's pass) sets a screen's metadata;
	// later breakpoints only add their shot or error. The passes run
	// concurrently, so their records are merged here afterwards, in
	// breakpoint order, which keeps the manifest's screen order the same from
	// run to run.
	const screens = new Map<string, Screen>();
	async function mergeRecord(bpId: string, rec: CaptureRecord): Promise<void> {
		let s = screens.get(rec.id);
		if (!s) {
			s = {
				id: rec.id,
				pass: rec.pass,
				page: rec.page,
				tab: rec.tab ?? null,
				title: rec.title,
				route: rec.route,
				state: rec.state,
				shots: {},
				errors: {},
			};
			if (rec.note) s.note = rec.note;
			screens.set(rec.id, s);
		}
		if (rec.buf) {
			const file = `${rec.id}__${bpId}.jpg`;
			await writeFile(path.join(SHOTS_DIR, file), rec.buf);
			s.shots[bpId] = `shots/${file}`;
		} else if (rec.error) {
			s.errors[bpId] = rec.error;
		}
	}

	// Every pass has its own browser context, so the passes share nothing but
	// the session token.
	const passes = BREAKPOINTS.flatMap((bp) =>
		(["anon", "auth"] as const).map((pass) => ({ bp, pass })),
	);
	const browser = await chromium.launch({ headless: true });
	let results: CaptureRecord[][];
	try {
		// Every pass runs at once. Each is mostly settle()'s waits, which
		// overlap freely. What the passes contend for is Chromium's one GPU
		// process, which draws every context's pages in software and can slow
		// a page past settle()'s fixed wait, so the shot catches it half
		// drawn. If shots come out half drawn, cap this below passes.length.
		results = await mapLimit(passes, passes.length, async ({ bp, pass }) => {
			const ctx = await browser.newContext(contextOptions(bp));
			if (pass === "auth") {
				await ctx.addCookies([sessionCookie(token, baseUrl)]);
			}
			const page = await ctx.newPage();
			info(`[${bp.label} ${pass}] capturing…`);
			const phone = bp.phone ?? false;
			const recs =
				pass === "anon"
					? await captureAnon(page, baseUrl, ids, only, phone)
					: await captureAuth(page, baseUrl, ids, only, phone, {
							isAdmin,
							tournamentSlug,
							ownsGame,
							ownsScreenshotGame,
							ownsArticle,
						});
			await ctx.close();
			return recs;
		});
	} finally {
		await browser.close();
		await deleteLocalSession(token);
	}

	// A run with no shot and no note has nothing to show, and writing it would
	// report success. A scoped run captures no screens when the run skips its
	// page: local D1 has no subject for it (a tournament, a challenge, a
	// screenshot game, an article, an own article), or the signed-in user is not
	// the local admin. It also has no shot when every capture fails, as when
	// the Worker answers 429. A full run always holds the redirect routes'
	// note, so this check never stops one.
	const records = results.flat();
	if (!records.some((r) => r.buf != null || r.note != null)) {
		const run = only != null ? `--page ${only}` : "The run";
		if (records.length === 0) {
			throw new Error(
				`${run} captured no screens: local D1 holds nothing for it ` +
					"to show, or the signed-in user does not clear its gate.",
			);
		}
		const errors = new Set(records.flatMap((r) => r.error ?? []));
		throw new Error(
			`${run} captured no shots. Every capture failed:\n` +
				[...errors].map((e) => `  - ${e}`).join("\n"),
		);
	}

	// The clear waits until every pass has returned and the run has passed
	// the check above, so a run that throws first leaves the previous bundle
	// in place. It removes only the files this script owns, and never
	// the output dir itself, so a hand-written file kept there survives a
	// regeneration.
	await rm(SHOTS_DIR, { recursive: true, force: true });
	for (const f of GENERATED_FILES) {
		await rm(path.join(OUT_DIR, f), { force: true });
	}
	await mkdir(SHOTS_DIR, { recursive: true });
	for (const [i, recs] of results.entries()) {
		for (const rec of recs) await mergeRecord(passes[i].bp.id, rec);
	}

	const meta = {
		generatedAt: new Date().toISOString(),
		baseUrl,
		ids,
		breakpoints: BREAKPOINTS,
		page: only,
	};
	const screenList = [...screens.values()];

	await writeFile(
		path.join(OUT_DIR, "manifest.json"),
		JSON.stringify({ ...meta, screens: screenList }, null, "\t") + "\n",
	);
	await writeFile(
		path.join(OUT_DIR, "README.md"),
		renderReadme({ meta, screens: screenList }),
	);
	await writeFile(
		path.join(OUT_DIR, "index.html"),
		renderIndexHtml({ meta, screens: screenList }),
	);

	const shotCount = screenList.reduce(
		(n, s) => n + Object.keys(s.shots).length,
		0,
	);
	const errCount = screenList.reduce(
		(n, s) => n + Object.keys(s.errors).length,
		0,
	);
	ok(
		`Wrote ${path.relative(process.cwd(), OUT_DIR)}/ — ` +
			`${screenList.length} screens, ${shotCount} shots` +
			`${errCount ? `, ${errCount} capture errors` : ""}.`,
	);
}
