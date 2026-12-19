# API Reference

The Per-Ankh HTTP API — the Cloudflare Worker under `cloud/`, served at `https://api.per-ankh.app`.

This doc tracks `main`. When the code and this doc disagree, **the code wins**. File a fix against this doc.

`cloud/src/routes-doc.test.ts` checks only that the `### METHOD /path` headings match the `ROUTES` table in `cloud/src/index.ts`: one heading per route, no more and no fewer. Adding, renaming, or removing an endpoint fails that test until this doc is updated in the same change. Nothing checks the text under a heading.

## Contents

- [Conventions](#conventions) — base URL, auth tiers, error envelope, identifiers, rate limits, CORS, caching, PII
- [Authentication](#authentication--v1auth) — `/v1/auth/*`
- [Games](#games--v1games) — `/v1/games/*`
- [Guides](#guides--v1guides) — `/v1/guides/*`
- [Collections](#collections--v1collections) — `/v1/collections`
- [Users & profiles](#users--profiles) — `/v1/users/*` (public)
- [Global stats](#global-stats--v1stats) — `/v1/stats`
- [Ad-hoc queries](#ad-hoc-queries--v1query) — `/v1/query`
- [Account](#account) — `/v1/users/me/online-ids`, profile URL, rules acceptance, your guides, settings
- [Tournaments — reads](#tournaments--reads)
- [Tournaments — lifecycle & configuration](#tournaments--lifecycle--configuration)
- [Tournaments — slots](#tournaments--slots)
- [Tournaments — matches](#tournaments--matches)
- [Tournaments — admins](#tournaments--admins)
- [Tournaments — player self-service](#tournaments--player-self-service)
- [Tournaments — predictions](#tournaments--predictions)
- [Tournament export](#tournament-export)
- [Challenge maps](#challenge-maps--v1challenges) — `/v1/challenges/*`
- [Site admin: games](#site-admin-games--v1admingames) — `/v1/admin/games/*`
- [Site admin: featured videos](#site-admin-featured-videos--v1adminfeatured-videos) — `/v1/admin/featured-videos*`
- [Site admin: screenshot moderation](#site-admin-screenshot-moderation--v1adminscreenshots) — `/v1/admin/screenshots*`
- [Site admin: guide moderation](#site-admin-guide-moderation--v1adminguides) — `/v1/admin/guides*`
- [Site admin: ratings](#site-admin-ratings--v1adminratingsrebuild) — `/v1/admin/ratings/rebuild`
- [Diagnostics](#diagnostics) — `/v1/csp-report`

---

## Conventions

### Base URL & environments

| Environment | API base |
| --- | --- |
| Production | `https://api.per-ankh.app` |
| Staging | `https://api-staging.per-ankh.app` |
| Local dev | `http://localhost:8787` |

All paths are versioned under `/v1`. The frontend client (`src/lib/api-cloud.ts`) defaults to `https://api.per-ankh.app/v1`.

### Authorization tiers

Auth is enforced inside each handler (not declared on the route). Every endpoint below is tagged with one of:

- **Public** — no session required; reachable by any client (including non-browser clients, which ignore CORS).
- **Public (owner extras)** — works anonymously, but a valid session widens the response: the owner sees their private games, tournament admins see admin-only fields. Anonymous callers see the public-only shape.
- **Session** — any logged-in user. Anonymous → `401 UNAUTHORIZED`.
- **Site admin** — the `ADMIN_DISCORD_ID` secret. Non-admins get `404` (existence hidden) unless noted otherwise.
- **Tournament admin** — the tournament's creator or a granted co-admin (`requireTournamentAdmin`). Non-admins → `403 NOT_TOURNAMENT_ADMIN`.
- **Tournament creator** — creator or site admin only (co-admins excluded).
- **Match participant** — either match slot's claiming user (a fallback tier on the schedule endpoint).
- **Beta** — the tournament-create allowlist (`isTournamentBeta`). Gates tournament creation only.

### Authentication model

Auth is a session cookie (name `session`; `session_staging` on staging), `Domain=per-ankh.app`, `HttpOnly`, `SameSite=Lax`, `Secure` on HTTPS, 30-day TTL, backed by KV. Obtain it via the Discord OAuth flow (`POST /v1/auth/discord/start` → Discord → `POST /v1/auth/discord/callback`), or locally via `GET /v1/auth/dev/login` (disabled on HTTPS). `is_admin` / `is_beta` on `GET /v1/auth/me` are advisory for frontend gating only — the Worker re-checks server-side on every privileged call.

### Request format

- JSON bodies: `Content-Type: application/json`. Non-JSON where a body is required → `415 UNSUPPORTED_MEDIA_TYPE`; malformed JSON → `400 INVALID_JSON`; schema failure (Valibot) → `400 INVALID_BODY`.
- `POST /v1/games` and `POST /v1/admin/games/:user_id/reparse-upload` take `multipart/form-data`.

### Response & error envelope

Success bodies are endpoint-specific JSON (or a binary stream for downloads/exports). Errors are `{ "error": string, "code"?: string }`, with optional extra fields (e.g. `qualifier_count`). Unhandled `500`s also include `request_id` in the body.

Every response that belongs to a single caller carries an `X-Request-Id` header. A response a shared cache may store does not — the endpoints listed under [Caching](#caching), and for `GET /v1/games/:id` its non-owner body only. That omission is deliberate: a stored entry outlives the request that filled it, so the header would hand every later caller the request id of whoever filled it, and a cache hit emits no access-log line for the caller to be found in anyway. Quote the id from a `private` response; on a shared one, quote the URL and the time.

### Identifiers

- Game, tournament, slot, match, user ids are **21-char nanoids** (`[A-Za-z0-9_-]{21}`).
- Tournament **slugs** match `^[a-z0-9][a-z0-9-]{0,63}$`. Every public per-tournament **read** takes either form — the id or the slug — including the detail read, whose heading keeps `:slug` as its route key. Tournament **mutations**, plus the `/export` and `/admins` reads, take the 21-char id alone.
- Match **part** ids are `[A-Za-z0-9_-]{1,40}`.

### Profile slugs

A user's `slug` is the `<slug>` in `per-ankh.app/u/<slug>` — a separate namespace from tournament slugs, matching `^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$` (3–30 chars), unique across users, and public on every payload that names a person.

It is **derived, not claimed**: at first login the effective display name (`COALESCE(alias, display_name)`) is lowercased, whitespace becomes hyphens, anything outside `[a-z0-9-]` is dropped, hyphen runs collapse, and leading/trailing hyphens are trimmed. If the result fails the format rule, hits the reserved list, or is already taken, the user simply gets **no slug** — there is no numeric-suffix disambiguation and no truncation, and `null` stays a normal value on every payload that carries one. Existing rows are filled in by `./per-ankh admin backfill-slugs`, not by a migration (SQLite has no regex). Derivation runs on the first-login INSERT only, which is what makes a released slug stay released.

From there it's the user's: [`POST /v1/users/me/slug`](#post-v1usersmeslug) renames it (7-day cooldown), [`DELETE`](#delete-v1usersmeslug) releases it. A released name is immediately claimable by anyone, so `/u/<name>` may retarget; `/users/<user_id>` is the permalink that never moves, and [`GET /v1/users/:user_id`](#get-v1usersuser_id) keeps serving every profile either way.

### Rate limiting

Counters live in the D1 `events` table and are keyed per-user, per-IP, or globally depending on the endpoint. The exceptions are the two `ai_usage` buckets, which read the `ai_usage` table. Notable buckets:

Two things shape what "per IP" means for traffic that arrives through `per-ankh.app`'s server-side rendering, since those subrequests leave Cloudflare's SSR egress rather than the visitor's connection:

- **The visitor is the bucket.** The frontend Worker forwards the visitor's edge address and authenticates itself with the `SSR_TRUSTED_KEY` shared secret; `adoptTrustedFrontend` (`cloud/src/util.ts`) verifies it once at the Worker's entry and swaps the address in before any handler reads it. Without a valid key those headers are stripped, so a caller can't claim an address it doesn't have — and with the secret unset on either Worker, nothing is forwarded and every counter behaves as it did before. The address is all that travels: the visitor's User-Agent is deliberately **not** forwarded, because it would extend the scraper exemption below to anyone who types `Discordbot/2.0` into a header.
- **The address is the only thing the key buys.** Every read is gated and charged the same for every caller — there is no cheaper class of read and no discount for being our own SSR Worker. A cold `/tournaments/[slug]` costs one slot (the page read) whether it was server-rendered or reached by a hydrated navigation, and the stats page costs three, or four once its Records tab is opened. That is why the ceilings below are stated in **reads**: converting to page loads is the operator's job, and the fan-out is the conversion factor. The tournament-page ceiling is four times the others because it was set when a page was four reads; its per-page figure is open in issue #364.

The three tournament read buckets are split by the *surface that spends them*, not by feature: a read a busy page makes on every render must not share a budget with the pages it could otherwise take down (see `cloud/src/tournament/limits.ts`).

| Bucket | Limit | Applies to |
| --- | --- | --- |
| `anon_read` | 200 / hr per IP | non-owner game reads, signed in or not (`GET /v1/games/:id`), and every `GET /v1/games/public-recent` read |
| `tournament_view` | 2400 reads / hr per IP | the tournament page reads: the page read, detail, standings, bracket, rounds, matches, match detail, all three stats endpoints, the video archive, the predictions read, and the profile Tournaments tab — plus the **home page**, whose Featured Tournament panel spends 1 (the page read) per load. 1 read per tournament page load (2 on predictions, plus 2 per pick, which refreshes both; 3 on stats, 4 with the Records tab open), so ~2400 page loads an hour. The ceiling was set when a page load was ~4 reads; its per-page figure is open in issue #364. The ceiling is the `TOURNAMENT_VIEW_PER_HOUR` var, so it can be retuned mid-event with `wrangler secret put` instead of a redeploy — until the next deploy restores the `wrangler.toml` value |
| `tournament_list_view` | 600 reads / hr per IP | `GET /v1/tournaments` — the `/tournaments` index and the admin dashboard. Its own budget, not `tournament_view`'s: a list read on a busy index must not decide when `/tournaments/[slug]` starts refusing. Own ceiling var (`TOURNAMENT_LIST_VIEW_PER_HOUR`), retuned the same way |
| `og_card_view` | 600 reads / hr per IP | `GET /v1/games/:id/card.png`. Its own budget: this meters whatever fetched a link someone pasted into a chat, where `anon_read` meters people reading the page — on one bucket a link going round a busy server would decide when the game pages start refusing. Own ceiling var (`OG_CARD_VIEW_PER_HOUR`) |
| `momentum_summary_view` | 600 reads / hr per IP | `GET /v1/games/:id/momentum-summary`. Its own budget: the route is signed-in only and polled, where `anon_read` meters non-owner game reads. A view that starts a summary attempt polls at most 14 times and usually once, and no view polls once the summary is stored. Own ceiling var (`MOMENTUM_SUMMARY_VIEW_PER_HOUR`) |
| `tournament_link_view` | 600 reads / hr per IP | `GET /v1/games/:id/tournament-link`. Its own budget for the same reason: every game-page render calls it, and sharing let a `/games/*` crawl 429 the tournament pages. Own ceiling var too (`TOURNAMENT_LINK_VIEW_PER_HOUR`) |
| `global_stats_view` | 600 reads / hr per IP | `GET /v1/stats` and `GET /v1/stats/records`. Per IP even though the endpoint requires a session, matching the other read budgets — the session is the door, this is the throughput. Its own budget rather than a share of `anon_read`: pooling them would tie `/stats`'s abuse ceiling to the cold-start ceiling, two knobs that want to move independently. One read per page load — two when the Records tab is opened, which fetches its own payload — so 600 is 600 page loads an hour. The records endpoint shares this budget rather than taking its own: it is the same corpus, the same cost on a miss and the same page asking, so a separate ceiling would only let one of the page's two reads starve the other. Own ceiling var (`GLOBAL_STATS_VIEW_PER_HOUR`), retuned like the tournament ones |
| `ad_hoc_query_view` | 300 reads / hr per IP | `GET /v1/query` and `GET /v1/query/catalog`. Its own budget, and specifically not a share of `global_stats_view`: this is the one endpoint whose cost per request the *caller* picks — a count over `wonder_events` and an average over `game_player_turn` are the same request to the ceiling and are not the same query — so its ceiling has to move without moving the stats bundles'. The catalog shares this budget rather than taking its own, the way the records endpoint shares `global_stats_view`: it is the same surface and the same visitor asking, and it reads D1 too (two roster scans). An Explore load is one catalog read and each question after it is one more, so 300 is a page load and 299 questions an hour. Lower than the 600 the other read budgets share because a question is the most expensive read here rather than the cheapest; what the right number is depends on a per-request cost nobody has measured yet, which is what the shape fields on this route's access-log line exist to produce. Own ceiling var (`AD_HOC_QUERY_PER_HOUR`) |
| `ai_usage` (questions) | 10 / 24 hr per user, 60 / hr per IP, 300 / hr global | `POST /v1/query/ask`. Counts **questions** that reach the model, as the `ask` rows in the `ai_usage` table rather than `events`: a retry is part of its question, and a question the answer cache answers is not counted. None of the three bounds spend; the `ai_usage` budgets below do, and a question is refused once the month's budget or Explore ask's daily ceiling is spent. Its own limits, not a share of `ad_hoc_query_view`: a spent limit stops the question input and leaves the builder working. `cloud/wrangler.toml` derives the numbers from the eval's cost per call. Own vars (`PER_USER_QUERY_ASKS_PER_DAY`, `PER_IP_QUERY_ASKS_PER_HOUR`, `GLOBAL_QUERY_ASKS_PER_HOUR`) |
| `ai_usage` (spend) | $10 / calendar month over every AI feature; $0.50 / calendar day over Explore ask; $0.50 / calendar day over the classifier; $0.50 / calendar day over the momentum summary | The hard ceiling on Workers AI spend (issue #413, `cloud/src/ai-usage.ts`). Every model call is a row in the `ai_usage` table: `POST /v1/query/ask`, `POST /v1/games/:id/screenshots`, `POST /v1/guides/:id/images`, `POST /v1/guides/:id/publish`, and the momentum summary attempt a signed-in `GET /v1/games/:id` starts. A row is reserved at the call's worst case before the model runs and settled with the tokens the reply reported, priced per model, so the ledger can over-count and never under-counts. The monthly budget is one pool over the UTC calendar month: whichever feature spends it, all five refuse until the month turns. There are three daily ceilings over the UTC calendar day: one sums Explore ask, one sums the three classifier endpoints, and one sums the momentum summary. Each stops abuse of its own feature from spending the month's pool, so that abuse pauses its feature for the day and leaves the others working. A request is refused before the model runs. Vars `AI_MONTHLY_BUDGET_USD` (whole USD), `ASK_DAILY_BUDGET_CENTS`, `CLASSIFIER_DAILY_BUDGET_CENTS` and `MOMENTUM_SUMMARY_DAILY_BUDGET_CENTS` (whole cents). Each can be retuned with `wrangler secret put` instead of a redeploy, until the next deploy restores the `wrangler.toml` value. A value that is not a whole number of 1 or more, `0` included, falls back to the default. `docs/cloud-deploy-plan.md` §3.7.1 has the command |
| `season_view` | 600 reads / hr per IP | `GET /v1/stats/players`. Its own budget rather than a share of `anon_read`: `/players` and `/games/*` are different populations, and pooling them would let a crawl of game pages decide when the players board starts refusing. Not a share of `global_stats_view` either — `/players` is anonymous where `/stats` is session-gated. One read per `/players` load — the board named in the URL, and only that board — so 600 is 600 page loads an hour. Own ceiling var (`SEASON_VIEW_PER_HOUR`), retuned like the others |
| `home_summary_view` | 600 reads / hr per IP | `GET /v1/home-summary`. Its own budget rather than a share of `anon_read` even though one home page load spends both: `anon_read` at 200/hr is already the tightest ceiling that page meets, so pooling would halve its headroom against itself. Not a share of `global_stats_view` either — home is anonymous where `/stats` is session-gated. One read per home page load, so 600 is 600 loads an hour. Own ceiling var (`HOME_SUMMARY_VIEW_PER_HOUR`) |
| `tournament_export` | 30 / hr per user | `GET /v1/tournaments/:id/export` |
| `guide_export` | 30 / hr per user | `GET /v1/guides/:id/export`. Each export reads every image the guide references out of R2, up to 20. Own ceiling var (`GUIDE_EXPORTS_PER_HOUR`) |
| `tournament_admin` | 30 / hr per user | tournament admin mutations |
| `tournament_schedule` | 60 / hr per user | match schedule + caster self-service |
| `tournament_prediction` | 120 / hr per user | the four prediction writes (match pick and champion pick, set and clear); counted per write that commits, so a refused one costs nothing. A clear with no pick to remove answers 204 and counts |
| `tournament_create` | 5 / hr per user | `POST /v1/tournaments` |
| `challenge_view` | 600 reads / hr per IP | the challenge pages: `GET /v1/challenges` and `GET /v1/challenges/:number`. Own ceiling var (`CHALLENGE_VIEW_PER_HOUR`), retuned like the tournament ones |
| `challenge_link_view` | 600 reads / hr per IP | `GET /v1/games/:id/challenge-link`. Its own budget for the `tournament_link_view` reason: every game-page render calls it, and sharing would let a `/games/*` crawl 429 the challenge pages. Own ceiling var (`CHALLENGE_LINK_VIEW_PER_HOUR`) |
| `challenge_create` | 5 / hr per user | `POST /v1/challenges` (a map is a 1–50 MB R2 put, the same reason `tournament_create` is 5) |
| user search | 60 / hr per user | `GET /v1/users/search` |
| `user_search_public` | 300 / hr per user | `GET /v1/users/public-search` |
| `slug_claim_attempt` | 15 / hr per user | `POST` + `DELETE /v1/users/me/slug` (counts attempts, not successes) |
| `screenshot_view` | 600 / hr per IP | `GET /v1/games/:id/screenshots` + `GET /v1/users/:user_id/screenshots` — ONE budget for both, because each is one read per gallery viewed; its own rather than a share of `anon_read` because the game's gallery read runs on every game render (the client reads it in the game's shared layout, so once for whichever of its views is entered). Own ceiling var (`SCREENSHOT_VIEW_PER_HOUR`) |
| `screenshot_upload_attempt` | 20 / hr per user | `POST /v1/games/:id/screenshots` (counts attempts, not successes — a refused upload spends a classifier call and no quota, so the 5-per-game / 100-per-account caps bound storage and only this bounds inference spend). Tighter than the save-upload ceiling on purpose: saves get bulk-reuploaded whenever `PARSER_VERSION` moves, screenshots never do. Own ceiling var (`PER_USER_SCREENSHOTS_PER_HOUR`) |
| `screenshot_report` | 20 / hr per user | `POST /v1/games/:id/screenshots/:screenshot_id/report` (counts **reports that landed**, not attempts — a 200 is not the test, since a repeat the upsert dropped answers 200 and writes nothing. Unlike `screenshot_upload_attempt` above, these rows are the reports' own accountability record and are `KEEP_FOREVER`, so a row per attempt that wrote nothing would accumulate in a list nothing prunes. The composite PK already holds a reporter to one report per screenshot, so what this bounds is the queue). Own ceiling var (`PER_USER_SCREENSHOT_REPORTS_PER_HOUR`) |
| upload | per-user + per-IP + global | game upload |
| `download` | per-user + per-IP (`PER_USER_DOWNLOADS_PER_HOUR`, `PER_IP_DOWNLOADS_PER_HOUR`) | game download and challenge-map download |

Over-limit → `429` with an endpoint-specific `code`. Known scraper User-Agents are exempt from the read/view limits, and from their audit rows too — so an exempt read leaves no trace in `events`. The exemption is keyed on a self-declared header, which is why the visitor's UA isn't forwarded across the SSR hop: it applies to a caller hitting the API directly and not to page traffic through `per-ankh.app`.

### CORS

All paths use **credentialed, echo-Origin** CORS (the request `Origin` is reflected when in `ALLOWED_ORIGINS = https://per-ankh.app, http://localhost:1420`) so cookies traverse `per-ankh.app ↔ api.per-ankh.app`. CORS is browser-enforced only; a non-browser client is unaffected.

### Caching

A **shared cache runs in front of the Worker** (`[cache]` in `cloud/wrangler.toml`). On a hit the Worker does not run at all: nothing authorizes, nothing spends a rate-limit budget, nothing writes an audit row, and no access-log line is emitted. Two properties of that cache decide what every endpoint below may say:

- A `200` with **no** `Cache-Control` is not opted out — it gets RFC 9111 heuristic freshness, 7200 seconds.
- `Cookie` is **not** in the cache key. The key is the path and query string (plus the Worker version); the session cookie this API authenticates with is invisible to it, as is `Authorization`. `Vary` *is* honored, so `Vary: Cookie` is the one way to put the viewer into the key.

So the default is closed, and applied rather than merely conventional: a response on an endpoint that did not declare itself shareable is rewritten **`Cache-Control: private, no-store`** on the way out, whatever its handler built. Endpoints that may be stored in a shared cache declare it in the route table (`sharedCache`, `cloud/src/index.ts`) and are audited by `cloud/src/shared-cache-routes.test.ts`; they are exactly these:

| Endpoint | Directive | Why it is shareable |
| --- | --- | --- |
| `GET /v1/games/public-recent` | `public, max-age=300, s-maxage=60` | reads no session |
| `GET /v1/games/:id` | `public, max-age=3600, s-maxage=60` (non-owner) | two bodies on one URL, separated by `Vary: Cookie, Origin`; the owner's is `private, no-store` |
| `GET /v1/games/:id/card.png` | `public, max-age=31536000, s-maxage=86400`; the `302` to the canonical query string is `public, max-age=3600, s-maxage=3600` | reads no session; `is_public = 1` is the whole visibility rule, and the `v`/`c` query string is in the key |
| `GET /v1/stats`, `GET /v1/stats/records` | `public, max-age=0, s-maxage=60` | session-gated but viewer-independent — `is_public = 1` is the whole visibility rule |
| `GET /v1/stats/players` | `public, max-age=300, s-maxage=60` | anonymous; board and window are query parameters |
| `GET /v1/query` | `public, max-age=0, s-maxage=60` | session-gated but viewer-independent; the whole selection is in the query string, and so in the key |
| `GET /v1/query/catalog` | `public, max-age=0, s-maxage=300` | constant data serialized from a module, plus two viewer-independent rosters (tournaments, players) — it moves on a deploy, when a tournament's first match is reported, or when an account's first public game lands |
| `GET /v1/home-summary` | `public, max-age=0, s-maxage=60` | anonymous, no parameters |
| `GET /v1/creator-videos`, `GET /v1/tournament-videos`, `GET /v1/featured-videos` | `public, max-age=0, s-maxage=60` | pre-assembled feeds, identical for every caller |
| `GET /v1/featured-screenshots` | `public, max-age=0, s-maxage=60` | reads no session; the admin-starred strip is the same bytes for every visitor |
| `GET /v1/guides`, `GET /v1/users/:user_id/guides` | `public, max-age=0, s-maxage=60` | read no session |
| `GET /v1/guides/by-slug/:slug` | `public, max-age=0, s-maxage=60` (non-author) | one body for every reader; the author's response is `private, no-store`, kept out of the shared key by `Vary: Cookie, Origin` |

The `s-maxage` values on those were inert before this cache existed — they constrained browsers and intermediaries only, since a Worker-generated response never reached Cloudflare's cache. They are live now, which is what makes the "edge-cached 60s" notes on the video, screenshot and stats endpoints below descriptions rather than intentions.

Downloads and exports are not JSON and carry their own directive: `private, max-age=300` for the save and challenge-map ZIPs, `private, max-age=0` for the admin download, `private, no-store` for the tournament CSV export and the guide export.

### PII

`online_id` (Steam/GOG/Epic) is stripped from game blobs for non-owner viewers via a deep walk (`stripOnlineIds`). The raw save ZIP retains it, which is why `GET /v1/games/:id/download` requires a session while the JSON `GET /v1/games/:id` serves public games anonymously. The address the game writes into each `<Player>`'s `Email` attribute is blanked whenever a ZIP is served to someone other than its owner. Map pins (`pings`) are not stripped. A public game serves every seat's note text — player-authored, and another player's words wherever the seat is not the uploader's — to anonymous and signed-in viewers alike. `discord_id` / `discord_username` appear as fields in three places. Admin-tier tournament responses carry them. The caller's own account reads carry them: `GET /v1/auth/me` returns both, and `POST /v1/auth/discord/callback` returns `discord_id`. [`GET /v1/users/search`](#get-v1userssearch) returns both for every matching user, to any signed-in caller. Two URLs carry the `discord_id`: a custom Discord avatar's `avatar_url` (see [`GET /v1/games`](#get-v1games)), and each opponent's `discord_url` on [`GET /v1/users/me/opponents`](#get-v1usersmeopponents). Public tournament payloads also carry a `discord_username` under other field names. A linked caster's `name` is the caster's `discord_username`, copied when the caster is added to a match. Match payloads serve it, and so does `caster_leaderboard[].name` on [`GET /v1/tournaments/:id/stats`](#get-v1tournamentsidstats). That endpoint's `player_picks[].name` is the slot's `discord_username` as of the match report, for claimed slots too. The `display_name` of a slot no account has claimed falls back to the slot's stored `discord_username`. A user's `slug` is public by design. It is derived from the effective display name (see [Profile slugs](#profile-slugs)) — never from `discord_username` or any other identity field the user hasn't already published — so the URL restates a name every public payload already renders. Since it is issued rather than chosen, `/u/<slug>` is an account-existence oracle keyed on display names; that is accepted, and users who don't want the URL can release it via [`DELETE /v1/users/me/slug`](#delete-v1usersmeslug). Log lines go through the `PII_KEYS` scrub in `cloud/src/log.ts`, which redacts every field it names. Traces are a second path that the scrub does not cover: each request's span carries its query string. `docs/cloud-deploy-plan.md` §6.1.4 names the routes whose query strings carry PII.

---

## Authentication — `/v1/auth/*`

### `POST /v1/auth/discord/start`
Begin the Discord OAuth (PKCE) flow.

- **Auth:** Public
- **Body:** JSON `{ redirect_uri: string, next?: string }`. `redirect_uri` required and must be an allowed origin + exactly `/auth/callback`; `next` is sanitized to a same-origin path.
- **Response 200:** `{ authorize_url: string }`; sets a short-lived `oauth_pending` cookie (5-min TTL).
- **Errors:** `400 INVALID_BODY`, `400 MISSING_REDIRECT_URI`, `400 INVALID_REDIRECT_URI`.
- **Notes:** Uses PKCE S256 + `prompt=none`. Pending state stored in KV for 300s.

### `POST /v1/auth/discord/callback`
Exchange the OAuth code for a session.

- **Auth:** Public (this call establishes the session).
- **Body:** JSON `{ code: string, state: string, redirect_uri: string }` (all required); also requires the `oauth_pending` cookie. `state` and `redirect_uri` are checked against the pending KV entry (timing-safe).
- **Response 200:** `{ user_id, discord_id, display_name, avatar_url, slug: string|null, next }`; sets the session cookie and clears `oauth_pending`.
- **Errors:** `400` (`INVALID_BODY`, `MISSING_FIELDS`, `MISSING_PENDING`, `PENDING_NOT_FOUND`, `STATE_MISMATCH`, `REDIRECT_URI_MISMATCH`), `500 CORRUPT_PENDING`, `502` (`TOKEN_EXCHANGE_FAILED`, `NO_ACCESS_TOKEN`, `USER_FETCH_FAILED`, `NO_USER_ID`), `500 UPSERT_FAILED`.
- **Notes:** Pending entry is single-use (read-then-deleted). On first-ever login, seeds a `Personal` collection, pins beta status, and claims any pre-linked tournament slots. Writes a `login` audit event.

### `GET /v1/auth/me`
Current session's user profile.

- **Auth:** Session.
- **Response 200:** `{ user_id, discord_id, display_name, discord_username, avatar_url, slug: string|null, is_beta: boolean, is_admin: boolean, default_game_public: boolean, stream_url: string|null, open_to_matches: boolean, timezone: string|null, terms_accepted_at: string|null }`.
- **Errors:** `401 UNAUTHORIZED` (also if the session points at a deleted user, which clears the cookie).
- **Notes:** Re-claims pre-linked tournament slots on every call. `slug` is the caller's profile URL, null when they have none — carried here so the account page has it without a second fetch. `is_beta`/`is_admin` are advisory (frontend gating); the server re-checks per endpoint. `terms_accepted_at` is when the account last accepted the rules text, an ISO instant (normalised from the column's `datetime('now')` text) or null. The account page compares it with `TERMS_EFFECTIVE_AT` (`src/lib/terms/effective.ts`) to say whether it covers the current text; the upload and publish endpoints gate on the column themselves, so it is advisory here too.

### `GET /v1/auth/dev/login`
Local-only login bypass (no Discord).

- **Auth:** Local only — returns `404 NOT_FOUND` unless `DEV_LOGIN` is set **and** the request is non-HTTPS. Dark in production.
- **Query:** `discord_id` (required, numeric snowflake ≤20 digits), `username` (required, ≤32, lowercased), `display_name` (optional, ≤64), `next` (optional, sanitized).
- **Response:** `302` redirect to `<frontendOrigin><next>` with the session cookie set.
- **Errors:** `404 NOT_FOUND`, `400 VALIDATION_ERROR`, `500 UPSERT_FAILED`.
- **Notes:** Also grants tournament beta (note `dev-login`) and seeds the `Personal` collection. See `docs/dev-login.md`.

### `POST /v1/auth/settings`
Update account settings (partial — only the fields sent are written).

- **Auth:** Session.
- **Body:** `UserSettingsSchema` — `{ default_game_public?: boolean, stream_url?: string|null, open_to_matches?: boolean, timezone?: string|null }`. `default_game_public` is the default visibility applied to newly uploaded saves. `stream_url` is the casting stream link (YouTube/Twitch allowlist, same as match-part streams), auto-attached when the user takes the streamer slot on a match part; `null` clears it. `open_to_matches` is whether other players may be shown this user as a suggested opponent — `false` removes them from everyone's list without stopping them getting their own. `timezone` is an IANA zone id (validated against `Intl` and stored canonicalized, so `america/new_york` is stored as `America/New_York`); the tournament scheduling DM reads it through `tournament_slots.user_id`, so it follows the player between seats. `null` clears it.
- **Response 200:** `{ default_game_public: boolean, stream_url: string|null, open_to_matches: boolean, timezone: string|null }` (the full current settings, whichever subset was written).
- **Errors:** `401 UNAUTHORIZED`, `400 INVALID_JSON`, `400 INVALID_BODY`.

### `GET /v1/auth/channels`
List the signed-in user's linked video/stream channels.

- **Auth:** Session.
- **Response 200:** `{ channels: { platform, channel_url, channel_id }[] }`.
- **Errors:** `401 UNAUTHORIZED`.

### `POST /v1/auth/channels`
Add or replace the user's channel for the platform the pasted URL belongs to. The Worker detects the platform from the URL and resolves it to a native channel id (YouTube: one Data API lookup for an `@handle` / legacy `/user/` URL; a `…/channel/UC…` URL resolves without a key). One channel per platform (upsert on `(user_id, platform)`).

- **Auth:** Session.
- **Body:** `AddChannelSchema` — `{ url: string }` (required, ≤500 chars).
- **Response 200:** `{ channel: { platform, channel_url, channel_id } }`.
- **Errors:** `401 UNAUTHORIZED`, `400 INVALID_JSON`, `400 INVALID_BODY`, `422 UNSUPPORTED_PLATFORM`, `400 INVALID_URL`, `422 UNRESOLVABLE_CUSTOM_URL`, `422 CHANNEL_NOT_FOUND`, `503 RESOLVE_UNAVAILABLE`, `502 RESOLVE_FAILED` / `RESOLVE_ERROR`.

### `DELETE /v1/auth/channels/:platform`
Remove the user's channel for a platform. Idempotent.

- **Auth:** Session.
- **Response 200:** `{ ok: true }`.
- **Errors:** `401 UNAUTHORIZED`.

### `GET /v1/auth/featured-videos`
The signed-in user's own featured videos, newest video first (`published_at DESC`) — their pick of their uploads, which [`GET /v1/users/:user_id/videos`](#get-v1usersuser_idvideos) leads with for every visitor. Uncapped: how many of their own videos a creator promotes is their call.

The user-scoped twin of the site-admin set ([Site admin: featured videos](#site-admin-featured-videos--v1adminfeatured-videos)), and stored the same way — a **snapshot** of the fields the platform owns (`user_featured_videos`), because the video a creator wants at the top of their tab is the first one to age out of their channel's ~15-entry feed. Identity is not snapshotted: `user_id` is both curator and uploader here, and the read joins `users` for the name and avatar, so a rename follows.

Unfeaturing keeps the row and dates it (`unfeatured_at`, migration 0052) rather than deleting it, because that row holds the only copy of a snapshot the feed may no longer be able to supply — so this read and the profile tab's both filter `unfeatured_at IS NULL`, and a video taken down leaves both at once.

- **Auth:** Session.
- **Response 200:** `{ videos: { id, title, url, thumbnail_url: string|null, published_at, platform, duration_seconds: null, user_id, display_name, slug: string|null, avatar_url }[] }`. `duration_seconds` is null for every row — the table has no such column; see [Video runtimes](#video-runtimes).
- **Errors:** `401 UNAUTHORIZED`.

### `POST /v1/auth/featured-videos`
Feature one of the signed-in user's own videos, named by platform + id.

- **Auth:** Session.
- **Body:** `FeatureMyVideoSchema` — `{ platform, video_id }`. `platform` must have a registered provider (`youtube`); `video_id` is ≤64 chars.
- **Response 200:** `{ ok: true }`.
- **Errors:** `401 UNAUTHORIZED`, `400 VIDEO_NOT_IN_CHANNELS`, `400 INVALID_BODY` / `INVALID_JSON`, `415 UNSUPPORTED_MEDIA_TYPE`.
- **Notes:** Deliberately **not** a snapshot body, unlike the admin write: the stored row renders on a public profile under the owner's name, so the Worker takes the snapshot from the user's own channel feeds (the same SWR-cached read the Videos tab is built from) rather than from anything the caller sends. Those feeds are the limit as well as the source for a *first* featuring: each carries a channel's twelve most recent uploads (`MAX_VIDEOS`), so a video that has aged out of them can't be snapshotted again. A row the caller already holds is the second way in — featuring a video they have featured before clears its `unfeatured_at` and restores the snapshot stored while the video was still in the feed, so taking an old upload off the tab stays undoable. What `VIDEO_NOT_IN_CHANNELS` is left meaning is a video the caller has neither published lately nor featured before, which is what makes "their own upload" true of every row in the table. Upserts on `(user_id, platform, video_id)`: re-featuring a video still in the feed refreshes its snapshot (a re-titled video, a rotated thumbnail) rather than failing, so the pin is safe to press twice.

### `DELETE /v1/auth/featured-videos/:platform/:video_id`
Unfeature one of the user's own.

- **Auth:** Session.
- **Path:** `platform` (lowercase), `video_id` (≤64 chars of `[A-Za-z0-9_-]`).
- **Response 200:** `{ ok: true }`.
- **Errors:** `401 UNAUTHORIZED`.
- **Notes:** A flip, not a delete: the row is kept with `unfeatured_at` set (migration 0052), filtered out of every read, and still there for [`POST /v1/auth/featured-videos`](#post-v1authfeatured-videos) to restore — which is what keeps unfeaturing a video the feed has since dropped from being permanent. Idempotent, and scoped to the caller's own rows: unfeaturing a video that isn't featured still succeeds (so the pin on a card and the Featured tab's Remove don't have to agree on which got there first, or on whether the row is already down), and unfeaturing one that is somebody else's featured video succeeds without touching it.

### `POST /v1/auth/logout`
End the current session.

- **Auth:** Public / idempotent — deletes the session if present; anonymous calls still succeed.
- **Response:** `204 No Content`; clears the session cookie.
- **Notes:** Writes a `logout` audit event only when a real session was torn down.

---

## Games — `/v1/games/*`

### `POST /v1/games`
Upload (or re-import) a parsed save.

- **Auth:** Session.
- **Body:** `multipart/form-data` — `data` (gzipped `FullGameData` JSON, ≤10 MB compressed / ≤50 MB decompressed, validated against `FullGameDataSchema`: `version` literal `2`, `parser_version` in `KNOWN_PARSER_VERSIONS`), `save` (raw ZIP, ≤50 MB), `uploader_player_index` (JSON `number | null`; `null` = observer mode). Optional: `tournament_match_id` (21-char), `tournament_slot_a_player_index` / `tournament_slot_b_player_index` (required for observer/admin tournament uploads); or `challenge_id` (21-char, exclusive with `tournament_match_id`) to submit the save as a run of a [challenge map](#challenge-maps--v1challenges).
- **Response:** `201 { game_id, url }` on first upload; `200 { game_id, url, reimported: true, from_version, to_version }` on re-import; `200 { game_id, url, tournament_match_reported: true }` when a dedup-hit relinks a match; `201`/`200 { …, challenge_submitted: true }` when the upload carried `challenge_id`.
- **Errors:** `400` (many: `INVALID_FORM`, `MISSING_DATA`, `MISSING_SAVE`, `MISSING_INDEX`, `INVALID_BLOB`, `NOT_COMPLETED`, `UNKNOWN_PLAYER_INDEX`, observer/slot-mapping codes, `INVALID_CHALLENGE_ID`, `STALE_PARSER`, `CHALLENGE_WRONG_SEAT`, `CHALLENGE_NOT_MET` — carries `{ verdict }`), `401 UNAUTHORIZED`, `403 NOT_MATCH_PARTICIPANT`, `404` (`MATCH_NOT_FOUND`, `CHALLENGE_NOT_FOUND`), `409` (`DUPLICATE`, `TOURNAMENT_COMPLETE`, `CHALLENGE_CLOSED`, `WRONG_HUMAN_COUNT`, `NO_WINNER`, `WINNER_NOT_IN_MATCH`, `DOWNSTREAM_BLOCKED` — a result for a championship match whose new winner would unseat the winner already reported in the match it feeds, `UPLOADER_LOCKED_TOURNAMENT`, `UPLOADER_CLAIM_DROPPED` — a re-import posted `uploader_player_index: null` for a game that records a claimed seat; the reparse surfaces serve that seat so it can be posted back, and dropping it would take the game out of its owner's stats corpus and duel record. Becoming an observer is `PATCH /v1/games/:id`'s job), `413` (`BLOB_TOO_LARGE`, `ZIP_TOO_LARGE`, `DECOMPRESSED_TOO_LARGE`), `429` (`RATE_LIMIT_USER` / `_IP` / `_GLOBAL`), `500` (`R2_FAILED`, `D1_FAILED`).
- **Notes:** Unknown `parser_version` → `400 INVALID_BLOB` (deploy Worker before frontend). Only completed games (`game_over`) accepted. Dedup keyed on SHA-256 of the raw ZIP per `(user_id, file_hash)`: same/older parser version → `409 DUPLICATE`, newer → re-import. A re-import keeps the game's screenshots and the reports filed against them — the games row's `INSERT OR REPLACE` cascades both tables away, so they are captured and restored inside the same batch; a newer parse of the save says nothing about a classifier's verdict on a picture of it, a star, or a takedown. Observer mode records `user_nation`/`user_won` NULL and captures no `online_id`. Tournament-linked uploads are forced `is_public=1` and moved to a `Tournament: {name}` collection. A `challenge_id` upload skips the `game_over` gate (a run ends when its objectives are met, not when the game does), must be parsed by `CHALLENGE_MIN_PARSER_VERSION` or newer (`400 STALE_PARSER` — the scorer reads fields older parses lack, and the verdict is persisted), must be uploaded from the challenge's seat (`uploader_player_index` = `setup.player_index`), and is scored server-side with the shared `scoreChallenge` — an unmet run is refused with `400 CHALLENGE_NOT_MET` and the full verdict so the client can show why. An accepted run is forced `is_public=1`, moved to a `Challenge #N` collection, and written to `challenge_submissions` with its verdict; a dedup hit on an already-uploaded save links that game instead (`200 { game_id, url, challenge_submitted: true }`), and a re-import keeps the submission row (and its `created_at`, the first-to-finish tiebreak). Not allowed on an admin reparse.

### `GET /v1/games`
List a user's games (search + filters + scope).

- **Auth:** Public (owner extras). With `?user_id`, session is optional and a non-owner/anonymous viewer is restricted to `is_public=1`. Without `?user_id`, a session is required (lists the caller's own library).
- **Query:** `user_id` (21-char), `limit` (default 50, max 500), `offset` (default 0), `scope` (`all`|`public`|`vs_ai`|`mp`|`tournament`|`<collection_id>`), `q` (free-text), `nation`, `date` (`YYYY-MM-DD`), `result` (`win`|`loss`), `sort` (default `date_desc`), `players` (`1` opts each row's roster in — one extra query per page, so only the profile's Games tab asks).
- **Response 200:** `GameListResponse` — `{ games: GameListItem[], total: number }`. Every `GameListItem` carries `uploader_player_index` — the seat the uploader claimed, null for an observer upload — which a reparse posts back unchanged so the same player is re-claimed — and `map_class`, the map script the save recorded. Under `?players=1` a row also carries `players: GameListPlayer[]` — the save's whole roster in `player_index` order, humans and AI, each `{ player_index, player_name, nation, is_human, user_id, slug, avatar_url }`. `user_id`/`slug`/`avatar_url` name the account a human seat's `online_id` resolves to under the rule the played-games board credits seats by (an id linked by exactly one account); all three are null for an unlinked or ambiguous id and for every AI seat. The `online_id` itself never leaves the Worker, and no `discord_*` field is serialized — but `avatar_url` is a `cdn.discordapp.com/avatars/<discord_id>/<hash>` URL, so the snowflake travels inside it, as it already does on the profile, standings and creator-feed payloads (the rationale is at `cloud/src/users.ts`, difference 2). Absent and empty differ: no `players` key means nobody asked, `[]` means the game has no `player_summaries` rows.
- **Errors:** `400 INVALID_USER_ID`, `401 UNAUTHORIZED`.

### `GET /v1/games/public-recent`
Most-recent public games across all users (home-page feed).

- **Auth:** Public. Serves `is_public=1` rows only.
- **Response 200:** `PublicRecentGamesResponse` — `{ games: PublicRecentGame[] }` (≤20), each with uploader identity (`uploader_user_id`, `uploader_display_name`, `uploader_slug: string|null`, `uploader_avatar_url`) and per-player `vp_series` points.
- **Errors:** `429 RATE_LIMIT`.
- **Notes:** `anon_read` bucket (200/hr per IP; scraper UAs exempt). Only `display_name`/`player_name` exposed — no `online_id`/email. Cached `public, max-age=300, s-maxage=60`.

### `GET /v1/stats/players`
Public site-wide leaderboard of games **played** per user, by category.

- **Auth:** Public.
- **Query:** `since` / `until` (optional, `YYYY-MM-DD`, `until` exclusive) — counts only games uploaded in the window (`created_at`, server-authoritative); the `/players` page's season boards, past seasons included. Invalid values are `400 INVALID_QUERY`. A closed window (`until` in the past) is **not** immutable — a visibility toggle, a newly linked online id, the reindex sweep that backfills `player_summaries.online_id`, and a deleted game all move a past window's counters — so every window, closed ones included, answers `max-age=300, s-maxage=60`. The `/players` page also sends `v` — its row-shape version (`PLAYERS_SHAPE_VERSION`, `src/lib/api-cloud.ts`), unread by the Worker: the URL is the cache key, so bumping it orphans the cached boards that predate a new field instead of leaving them a few minutes behind the deploy.
- **Response 200:** `{ players: [{ user_id, display_name, slug, avatar_url, duels_network, duels_cloud, ffas, total }] }`, ordered by total desc. `avatar_url` is the player's Discord avatar, built server-side from the stored hash (`buildAvatarUrl`, Discord's default avatar when they never set one) — the same select-use-don't-serialize shape the profile and standings payloads use. `slug` is the profile slug (null for a user without one), so a row links straight to `/u/<slug>` instead of taking the id permalink's 307 — the same field, for the same reason, that `GET /v1/users/public-search` returns. Playing is counted, not uploading: anyone's upload credits every human seat — the uploader via their claimed seat, others by matching the seat's online id (`player_summaries.online_id`, migration 0044) against `user_online_ids`. Matches double-uploaded by both players count once per player (deduped on `xml_game_id`). **Public games only** (`is_public = 1`, on every credit path) — the same visibility rule the profile card and the global corpus enforce: a save its owner kept private counts for nobody, and a match counts as soon as any one of its uploads is public. Duel = exactly two humans, split by game mode (`NETWORK` / `PLAY_BY_CLOUD`); FFA = 3+ humans; the remainder is derived client-side. Two uploads of one match can disagree on `game_mode` (each client reports the mode it ran in), and the non-local mode wins — a match someone played over the network is a network match however the other seat sat down at it; `NETWORK` over `PLAY_BY_CLOUD` if a match ever reports both.
- **Errors:** `429 RATE_LIMIT_SEASON`.
- **Notes:** Its own `season_view` bucket (600 reads/hr per IP; scraper UAs exempt), not a share of `anon_read`. Exposes only display names, Discord avatars, and counts — never online ids. Cached `public, max-age=300, s-maxage=60`. Backfill for pre-0044 rows is the admin reindex sweep (no re-uploads).

### `GET /v1/games/out-of-date`
The caller's games whose `parser_version` differs from a target (drives bulk reparse).

- **Auth:** Session (scoped to the caller).
- **Query:** `version` (required).
- **Response 200:** `{ games: [...], total }` (GameListItem-shaped, `uploader_player_index` included — it is the seat the bulk reparse re-sends). Not paginated.
- **Errors:** `401 UNAUTHORIZED`, `400 INVALID_QUERY`.

### `GET /v1/games/:id/download`
Download the save ZIP.

- **Auth:** Session (any logged-in user). The game must be `is_public=1` **or** the caller must be the owner, else `404` (hides existence).
- **Path:** `id` (21-char).
- **Response 200:** `application/zip` with `Content-Disposition`; `Cache-Control: private, max-age=300`. The owner gets the stored ZIP as a stream. Anyone else gets it with the `Email` attribute of every `<Player>` blanked.
- **Errors:** `401 UNAUTHORIZED`, `404` (`NOT_FOUND`, `BLOB_MISSING`), `429` (`RATE_LIMIT_USER` / `_IP`), `500 SAVE_UNREADABLE` (a non-owner's download of a stored ZIP the blanking cannot read).
- **Notes:** Auth-gated because the ZIP retains `online_id` (the JSON GET strips it for anon). `download` bucket: 50/hr per user, 100/hr per IP. A refused download (`500 SAVE_UNREADABLE`) counts against it.

### `GET /v1/games/:id`
Fetch the parsed game blob (JSON).

- **Auth:** Public (owner extras). Owner always allowed; non-owner only if `is_public=1`; anonymous on a private game → `401`, signed-in non-owner on a private game → `403`.
- **Path:** `id` (21-char).
- **Response 200:** the stored `FullGameData` JSON with injected top-level fields (`user_id`, `user_nation`, `uploader_nation`, `uploader_player_index`, `user_won`, `user_display_name`, `user_slug`, `display_name`, `updated_at`); owner additionally gets `is_public`. `updated_at` is what the page versions its `og:image` with — see [`GET /v1/games/:id/card.png`](#get-v1gamesidcardpng). `momentum_summary` `{ headline, points: [{ start_turn, end_turn, sentence }] }` is present, to every viewer, once the game's momentum summary is stored, and absent before that (issue #406). `momentum_summary_pending: true` is present when this view may have started a summary attempt, and absent otherwise.
- **Errors:** `404` (`NOT_FOUND`, `BLOB_MISSING`), `401 UNAUTHORIZED`, `403 FORBIDDEN`, `429 RATE_LIMIT`.
- **Notes:** Non-owner viewers get `online_id` stripped from the blob. The blob's `pings` (map pins, 2.30.0+) are served whole — every seat's, player-authored note text included. Non-owner reads, signed in or not, consume the `anon_read` bucket (200/hr per IP). Owner responses are `private, no-store`; public responses `public, max-age=3600, s-maxage=60` with `Vary: Cookie, Origin`.
- **Momentum summary.** A signed-in view of a two-human game with no stored summary starts one attempt on `ctx.waitUntil` after the response is built (`cloud/src/momentum-summary/`), so the response cannot carry the result. It carries `momentum_summary_pending` instead, and game detail's momentum chart (`GameMomentum.svelte`) polls [`GET /v1/games/:id/momentum-summary`](#get-v1gamesidmomentum-summary) for the result. The flag checks the session, the stored row and that the game has two humans. The attempt makes its other checks after the response is sent. A response served from the shared cache runs no handler and starts nothing. An attempt is refused, recording nothing, while the `SESSIONS_KV` key `momentum_summary:disabled` is present (a read that throws counts as present). It claims the game's `momentum_summaries` row before the model call, so concurrent first views make one call. The model call goes through the AI ledger as feature `momentum_summary`, charged to the viewer whose view started it, against the shared monthly budget and its own daily ceiling (`ai_usage` (spend) in the rate-limit table). A budget refusal gives the claim back and records nothing. A model error, a timeout or a reply that fails the checks stores no text and records the reason. A reply that fails the checks is retried by the next signed-in view, and a game is not tried again after two of them under one prompt version and model. A model error, a timeout or a cancelled attempt is not counted, and the game waits an hour before the next attempt. A new prompt version or model tries a game again. Nothing replaces a stored summary on its own, a reparse included. `./per-ankh admin momentum-summary status|off|on|failures|clear` operates it. `clear` deletes a game's row, and the game's next signed-in view starts a new attempt.

### `GET /v1/games/:id/card.png`
The game's link-preview image — a PNG render of the home feed's save card.

- **Auth:** Public. Serves `is_public=1` rows only; anything else is `404` (hides existence, and a crawler has no login to be sent to).
- **Path:** `id` (21-char).
- **Query:** `v` — the game's `updated_at`, which `GET /v1/games/:id` returns — and `c`, the renderer version (`OG_CARD_VERSION` in `src/lib/og-card.ts`). The URL is the cache key, so a bump of either orphans the stored card instead of leaving it stale. `games.updated_at` moves on every write to a **game row**, the admin reindex included — which matters because a reindex is what backfills `vp_series`/`momentum_series` and so turns "no sparkline" into "sparkline". It does not move for the uploader's display name, which `users` refreshes on every login; that reaches a stored card only when the game is next written.
- **Response 200:** `image/png`, 1200×630. The same tiles, the same momentum-or-VP chart and the same colours as `RecentSaveCard` on the home page, built as SVG and rasterized in the Worker with resvg-wasm (`cloud/src/og-card/`). No sprite icons and no uploader avatar — resvg makes no network requests, and neither asset is reachable without one.
- **Response 302:** any other query string — a stale `v` from an embed posted before the last reindex, a missing `c`, a made-up value, or the canonical pair with a third parameter added — redirects to the canonical query string for that game, `public, max-age=3600`. A URL already pasted into a chat keeps answering (Discord re-fetches an embed's image without re-reading the page's meta tags). The whole query string is compared rather than the two parameters read out of it, because the query string is what the edge keys on: a render per distinct string is what a spoofed scraper UA would otherwise have an endless supply of.
- **Errors:** `404 NOT_FOUND`, `429 RATE_LIMIT`.
- **Notes:** Its own `og_card_view` bucket (600/hr per IP, `OG_CARD_VIEW_PER_HOUR`; scraper UAs exempt) rather than a share of `anon_read` — this meters whatever fetched a pasted link, `anon_read` meters people reading the page. The one route a link-preview crawler reaches directly: everywhere else Discord arrives as an SSR subrequest with the User-Agent deliberately not forwarded. Cached `public, max-age=31536000, s-maxage=86400` — the `v`/`c` pair is what makes a long TTL safe for *content*, and the day at the edge is what bounds something the pair cannot: nothing purges a card when its game is made private or deleted, so a day is how long a withdrawn card carries on being served.

### `GET /v1/games/:id/tournament-link`
Whether a game is linked to a tournament match.

- **Auth:** Public (IP rate-limited).
- **Path:** `id` (21-char).
- **Response 200:** `{ link: GameTournamentLink | null }` — `link.tournament` `{ tournament_id, slug, name, status }` + `link.match` `{ match_id, phase, division, round_number, map_script, status, slot_a_id, slot_b_id, winner_slot_id, slot_a_display_name, slot_b_display_name }`; `{ link: null }` when unlinked.
- **Errors:** `429 RATE_LIMIT_TOURNAMENT_LINK`.
- **Notes:** `tournament_link_view` bucket (600/hr per IP; scraper UAs exempt) — its own, deliberately not the `tournament_view` one the tournament pages draw on. The budget is charged before the link is looked up, so an unlinked game costs a slot too.

### `GET /v1/games/:id/challenge-link`
Whether a game is a submitted run of a challenge map.

- **Auth:** Public (IP rate-limited).
- **Path:** `id` (21-char).
- **Response 200:** `{ link: { number, title, score_turn, rank } | null }` — `rank` is the run's position on the challenge leaderboard (best run per user).
- **Errors:** `429 RATE_LIMIT_CHALLENGE_LINK`.
- **Notes:** `challenge_link_view` bucket (600/hr per IP; scraper UAs exempt; `429 RATE_LIMIT_CHALLENGE_LINK`) — its own, not the challenge pages' `challenge_view`, for the same reason `tournament-link` has one. Charged before the lookup, so an unlinked game costs a slot too.

### `GET /v1/games/:id/momentum-summary`
Where a game's momentum summary stands (issue #406).

- **Auth:** Session required. The owner, or any signed-in user once `is_public=1`; anyone else on a private game → `403`.
- **Path:** `id` (21-char).
- **Response 200:** `{ status, summary? }`. `status` is the summary row's (`pending`, `done` or `failed`), or `none` when the game has no row. `summary` is present once the summary is stored, in the `momentum_summary` shape [`GET /v1/games/:id`](#get-v1gamesid) serves.
- **Errors:** `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`, `429 RATE_LIMIT_MOMENTUM_SUMMARY`.
- **Notes:** Game detail's momentum chart (`GameMomentum.svelte`) polls this while `GET /v1/games/:id` says an attempt may be running (`momentum_summary_pending`). It waits 3 s, polls every 2 s, and stops once the summary is stored, the attempt has failed, two answers in a row are `none`, or 30 s have passed (`WAIT_UNTIL_LIMIT_MS`, `src/lib/momentum-summary/limits.ts`), after which no attempt can still be running. It reads the games row and the summary row and never the blob. Starts no attempt: a failed attempt is retried by a later signed-in view of the game ([`GET /v1/games/:id`](#get-v1gamesid)). `momentum_summary_view` bucket (600/hr per IP; scraper UAs exempt), charged after the session check and before the lookup. `private, no-store`.

### `PATCH /v1/games/:id`
Update a game's visibility, collection, display name, or which player the owner was.

- **Auth:** Session + owner. Non-owner or missing game → `404` (does not distinguish).
- **Path:** `id` (21-char).
- **Body:** `GamePatchSchema` (all optional, ≥1 required) — `is_public` (boolean), `collection_id` (`number | null`, ≥1), `display_name` (`string | null`, 1–120 trimmed), `uploader_player_index` (`number | null`, ≥0; `null` = observer).
- **Response 200:** echoes only the supplied fields — `{ game_id, is_public?, collection_id?, display_name?, uploader_player_index?, user_nation?, user_won? }` (the last two are the values re-derived from the new pick).
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND` (non-owner / missing / non-owned `collection_id`), `404 BLOB_MISSING`, `400` (`INVALID_JSON`, `INVALID_BODY`, `UNKNOWN_PLAYER_INDEX`), `409` (`LINKED_TO_ACTIVE_TOURNAMENT`, `LINKED_TO_OPEN_CHALLENGE`, `HAS_SCREENSHOTS`, `UPLOADER_LOCKED_TOURNAMENT`), `429 RATE_LIMIT_USER`.
- **Notes:** `is_public` toggle rate-limited (`visibility_change`, 60/hr). Cannot set `is_public=false` while the game is linked to a non-`complete` tournament match, is a submitted run of a challenge that hasn't closed (the leaderboard links to it), or still has screenshots — those are served from a public, edge-cached host with no per-request gate, so a private game with screenshots would be one whose images stayed public anyway. `uploader_player_index` corrects the pick made at upload: the index must name a human in the stored blob's `player_roster`, and the handler re-derives `games.user_nation` / `user_won` and `player_summaries.is_uploader` from it — no reparse. Rate-limited 20/hr/user (`uploader_change`), and refused with `UPLOADER_LOCKED_TOURNAMENT` for a save linked to any tournament match, complete or not, where the slot mapping records the pick, and with `LINKED_TO_OPEN_CHALLENGE` for a run on a challenge that hasn't closed, where the upload pinned the uploader to the map's own seat. Duel ratings follow on the next cron rebuild.

### `DELETE /v1/games/:id`
Delete a game and its blobs.

- **Auth:** Session + owner. Missing game → `404`; non-owner → `403 FORBIDDEN` (note: leaks existence, unlike PATCH).
- **Path:** `id` (21-char).
- **Response:** `204 No Content`.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND`, `403 FORBIDDEN`, `409` (`LINKED_TO_ACTIVE_TOURNAMENT`, `LINKED_TO_OPEN_CHALLENGE`).
- **Notes:** Blocked while linked to any tournament whose status ≠ `complete`, and while the game is a run on a challenge that has not closed (the submission row would cascade away with it). Deletes R2 objects then the D1 row (child tables cascade) — including every `screenshots/{game_id}/…` object, listed by prefix from the screenshots bucket.

### `GET /v1/games/:id/screenshots`
One game's screenshots, newest first — the game's **Screenshots** view, and what decides whether that view's segment appears in the game's view toggle at all.

- **Auth:** None. Every screenshot's object is public (a screenshot requires a public game), so its metadata is too. The session is read all the same, for the owner-only leg under Notes.
- **Path:** `id` (21-char).
- **Response 200:** `{ screenshots: [{ screenshot_id, game_id, url, thumb_url, width, height, caption, status, featured, created_at }] }` — `url` is the stored WebP on the public image host, `thumb_url` the one Cloudflare Images transformation of it the grid tile uses (`/cdn-cgi/image/width=640,height=400,fit=cover/…`). Both are built server-side from the object key; a client must not assemble its own, because the thumbnail's options are also what a delete has to purge. `featured` says the screenshot is on the home strip — the `star` decision on [`POST /v1/admin/screenshots/:screenshot_id/moderate`](#post-v1adminscreenshotsscreenshot_idmoderate) — and is sent to every viewer, since it is a fact about the row and not about who asked; the gallery tile renders the star that toggles it for a site admin alone. A boolean rather than `featured_at`, because the control reads starred-or-not and the timestamp the strip orders by belongs to the strip's own payload. `created_at` is the upload instant, which the game's view states under each screenshot; it is normalised to ISO in SQL (`isoInstantSql`, `cloud/src/util.ts`) rather than sent as the column's `datetime('now')` text, because a browser's `Date` parser reads that shape as local time and would render the wrong day for any viewer behind UTC.
- **Errors:** `429 RATE_LIMIT_SCREENSHOT_VIEW` (`SCREENSHOT_VIEW_PER_HOUR`, 600).
- **Notes:** One rule, and it is the only viewer-dependent thing on the path: a published row goes to everyone, a **classifier-queued row goes to its uploader alone** (`status: "in_review"`, which the tile badges), and a taken-down row goes to nobody, since its object was deleted and an owner's tile could only render broken. The queued leg is what makes `PATCH /v1/games/:id`'s `HAS_SCREENSHOTS` refusal honest: a queued row holds a quota slot and pins its game public, so its owner needs a tile to delete. No `is_public` join: the invariant is enforced on write (this endpoint's `POST`, and `PATCH /v1/games/:id`'s `HAS_SCREENSHOTS`). Uncapped, because the 5-per-game storage cap bounds the result. An unknown game id answers an empty list rather than `404` — the read is against the screenshots table, not the game.

### `GET /v1/users/:user_id/screenshots`
One uploader's screenshots across all their games, newest first — the profile **Screenshots** tab.

- **Auth:** None, same reasoning as above, and the session is read for the same owner-only leg: this user's queued rows are returned only when this user is the one reading.
- **Path:** `user_id` (21-char).
- **Response 200:** as `GET /v1/games/:id/screenshots`, with each row additionally carrying `game: { game_name, display_name, user_nation, total_turns }` — the raw title fields, formatted client-side by `formatGameTitle`, so a tile can name and link the game it came from.
- **Errors:** `429 RATE_LIMIT_SCREENSHOT_VIEW` (the same budget — see below).
- **Notes:** Shares one per-IP budget with the game's gallery rather than taking its own: both are one read per gallery viewed, so there is nothing a second budget would protect (unlike the challenge/tournament *view* vs *link* split, which divided surfaces with different fan-out). Its own budget rather than a share of `anon_read` because the game's gallery read runs on every game render (see [Rate limiting](#rate-limiting)). Uncapped — the 100-per-account storage cap bounds the result. Whether the tab renders at all is [`GET /v1/users/:user_id`](#get-v1usersuser_id)'s `has_screenshots`, which applies this same rule against the same viewer, so the trigger can't disagree with this payload.

### `GET /v1/featured-screenshots`
The admin-starred set, newest star first — the home page's curated strip. Non-starred screenshots never reach `/`.

- **Auth:** None, and **no session is read at all** — unlike the two gallery reads above, whose owner-only leg makes their payload viewer-dependent. That is what the cache header below rests on: a shared edge cache cannot hold a response whose contents depend on who asked.
- **Response 200:** `{ screenshots: [...] }` — as [`GET /v1/users/:user_id/screenshots`](#get-v1usersuser_idscreenshots) (each row carries its `game`), plus `uploader: { user_id, display_name, slug, avatar_url }`, since this is the one screenshot payload that spans more than one person's shots. Identity is joined live rather than snapshotted, so a rename follows (the featured-videos stance). `status` is always `"published"` and `featured` always `true`: a hidden screenshot cannot be starred, a takedown clears the star, and the star is what selects these rows. Empty when nothing is starred.
- **Notes:** Ordered `featured_at DESC` — when the star was given, not when the screenshot was uploaded, which is the one place this feed and [`GET /v1/featured-videos`](#get-v1featured-videos) differ: a starred video is promoted inside a feed that exists anyway, while this strip **is** the curation. Re-starring keeps the original timestamp, so pressing the button twice doesn't move a screenshot to the front. Capped at 6, which is also the width the client's column ramp divides evenly (2 / 3 / 6); the client applies no second cap. Filters `hidden_at IS NULL` as well as `featured_at IS NOT NULL`, so the read stands on the column rather than on two writers staying coordinated. **Outside every read budget** (no `429` here), like the three video feeds the same page load fires: the `screenshot_view` budget exists because a gallery read is uncacheable, where this one answers every visitor the same bytes. Edge-cached 60s (`s-maxage`), no browser cache, so a new star shows up on reload. Best-effort: a D1 failure answers an empty strip rather than 500-ing the landing page. The star itself is one of the decisions on [`POST /v1/admin/screenshots/:screenshot_id/moderate`](#post-v1adminscreenshotsscreenshot_idmoderate).

### `POST /v1/games/:id/screenshots`
Attach a screenshot to a public game, screened by a classifier before anything is stored.

- **Auth:** Session + owner. Non-owner or missing game → `404` (does not distinguish).
- **Path:** `id` (21-char).
- **Body:** `multipart/form-data` — `image` (the WebP the browser re-encoded: ≤ 4 MiB, ≤ 2,097,152 px, ≥ 400 px on the long edge), optional `caption` (trimmed, ≤ 200 chars; empty is stored as null).
- **Response 201:** `{ screenshot: { screenshot_id, game_id, url, thumb_url, width, height, size_bytes, caption, status, created_at } }` — the two public URLs built from the object key, as the reads above return them, so an accepted upload can become a strip tile with no second request; `created_at` is normalised to ISO the same way the reads normalise it, since that tile states the upload date and must not be the one on screen parsed as local time; `status` is `published`, or `in_review` when the classifier put it in the admin queue — in which case the row still goes on the uploader's own strip, badged, because the reads above send it to them and nobody else.
- **Errors:** `401 UNAUTHORIZED`, `403 TERMS_NOT_ACCEPTED` (the code the UI turns into the terms prompt — see [`POST /v1/users/me/terms`](#post-v1usersmeterms)), `404 NOT_FOUND`, `409` (`GAME_NOT_PUBLIC`, `GAME_SCREENSHOT_LIMIT` 5 per game, `ACCOUNT_SCREENSHOT_LIMIT` 100 per account), `429 RATE_LIMIT_SCREENSHOT_UPLOAD` (`PER_USER_SCREENSHOTS_PER_HOUR`, 20), `400` (`INVALID_FORM`, `MISSING_IMAGE`, `EMPTY_IMAGE`, `INVALID_IMAGE`, `IMAGE_TOO_SMALL`, `INVALID_CAPTION`), `413 IMAGE_TOO_LARGE`, `422 SCREENSHOT_REJECTED` — carries `{ questions: string[] }`, the classifier questions that refused it, `429 RATE_LIMIT_AI_BUDGET` or `RATE_LIMIT_CLASSIFIER_DAILY` once the month's AI budget or the classifier's daily ceiling is spent (see the `ai_usage` bucket under [Rate limiting](#rate-limiting)), `503 CLASSIFIER_UNAVAILABLE`, `500` (`R2_FAILED`, `D1_FAILED`).
- **Notes:** Order is load-bearing — terms, ownership and visibility, the two caps, then the hourly budget, all before the free 400 px pre-filter and the paid classifier, so nothing certain to be refused costs an inference call. The `TERMS_NOT_ACCEPTED` 403 is tagged `setSecurityReason("terms_gate")`, so the `security_events` tee records it as what it is rather than as `auth_fail` ([security-events.md](security-events.md)). The dimensions are read from the WebP container itself, not from what the client claims. Clef is asked five questions in one forward pass (`cloud/src/screenshots/clef.ts`) against bands fitted by `npm run eval:screenshots`; they are conjunctive, so any one question rejecting refuses the upload and any one flagging stores the row with `hidden_at` set for the admin queue. The gate **fails closed**: a classifier error or an unreadable answer is a `503` and nothing is stored. The object goes to R2 at `screenshots/{game_id}/{screenshot_id}.webp` before the D1 insert, which carries both caps as a `WHERE` so two concurrent uploads can't race past one (the loser's object is deleted again). The hourly budget counts `screenshot_upload_attempt` rows — one per request that reaches the classifier, refused or not, since the caps bound storage and only this bounds inference spend — and a stored screenshot additionally writes a `screenshot_upload` audit event (90-day retention).

### `GET /v1/dev/images/:key`
Local-only image server for screenshots. Dark in production.

- **Auth:** Local only — `404 NOT_FOUND` unless `DEV_LOGIN` is set **and** the request is non-HTTPS, the same gate as [`GET /v1/auth/dev/login`](#get-v1authdevlogin).
- **Path:** the R2 object key, optionally preceded by a thumbnail's `cdn-cgi/image/<options>/` segment. Confined to the `screenshots/` and `guides/` prefixes, the two roots the bucket's images live under.
- **Response:** the object's bytes, `Content-Type` from its R2 metadata, `Cache-Control: no-store`.
- **Errors:** `404 NOT_FOUND` (gate closed, key outside both prefixes, or no such object).
- **Notes:** Production has **no Worker in the image path** — the R2 custom domain binds `img.per-ankh.app` to the bucket and the zone's transformation layer makes the tile — so that path has no local implementation, because it has no code. `wrangler dev` simulates the R2 binding, so a local upload stores real bytes and then hands the browser a correct *production* URL for an object only that machine holds. `./per-ankh dev` therefore points `SCREENSHOT_BASE_URL` here, and `src/hooks.server.ts` admits the API origin to `img-src` in dev. It does **not** transform: a thumbnail URL gets the original bytes, the options parsed off and discarded, since the tile's shape comes from the grid's CSS box either way. What stays unverifiable locally is the transformation itself, the Cache Rule, and purge-by-URL — all three are zone configuration. `no-store` rather than an imitation of the Cache Rule's TTLs, so a cached dev image can't outlive a delete and make the gallery disagree with local D1.

### `DELETE /v1/games/:id/screenshots/:screenshot_id`
Remove one of the caller's own screenshots. Permanent.

- **Auth:** Session + the screenshot's uploader. Anyone else, the wrong game, or no such screenshot → `404` (does not distinguish).
- **Path:** `id` (21-char game), `screenshot_id` (21-char).
- **Response 200:** `{ ok: true }`.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND`.
- **Notes:** This is the remedy `PATCH /v1/games/:id`'s `HAS_SCREENSHOTS` names — without it a game with a screenshot could not be made private by any route its owner has. It works on a classifier-queued row too, which is why both reads send such a row to its uploader: the remedy has to have a tile to be pressed on. Three steps, D1 row first (it is what a reader consults), then the R2 object, then **purge-by-URL** of both public URLs. The purge is not bookkeeping: the objects are public, edge-cached with a 30-day Edge TTL, and no Worker sits in the image path, so deleting the object alone leaves the edge serving it. It needs `CLOUDFLARE_ZONE_ID` and the `CLOUDFLARE_PURGE_TOKEN` secret; a failed or unconfigured purge is logged (`screenshot_purge_failed` / `screenshot_purge_unconfigured`) and does not fail the request, because the removal has already happened. The 2-hour Browser TTL is beyond any purge's reach, which is why clients remove the tile optimistically. A queued (`in_review`) screenshot is deletable too. Not rate-limited: the 100-per-account cap bounds the total and re-uploading spends the hourly classifier budget, so nothing new is left to bound. Writes a `screenshot_delete` audit event (90-day retention).

### `POST /v1/games/:id/screenshots/:screenshot_id/report`
Report a screenshot — moderation layer 2's entry point, feeding the same admin queue the classifier's uncertain band routes to.

- **Auth:** Session. `screenshot_reports.reporter_user_id` is `NOT NULL`, so a report names who filed it — which is what lets one reporter hold one report per screenshot, and what makes a pattern of reports legible.
- **Path:** `id` (21-char game), `screenshot_id` (21-char).
- **Body:** JSON `{ reason }`, one of `not_old_world`, `sexual_content`, `graphic_violence`, `real_person`, `personal_information`, `other` (`src/lib/screenshots/report-reasons.ts` — one list the schema, the reporter's radio group and the admin queue's labels all read). A closed list rather than free text: the ids mirror the classifier's own questions, so a report is directly comparable to the probabilities stored on the row, and the admin judges the image rather than a reporter's prose.
- **Response 200:** `{ ok: true }`.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND` (no such screenshot, not on that game, or already hidden — does not distinguish), `409 OWN_SCREENSHOT`, `429 RATE_LIMIT_SCREENSHOT_REPORT` (`PER_USER_SCREENSHOT_REPORTS_PER_HOUR`, 20), `400 INVALID_BODY` / `INVALID_JSON`, `415 UNSUPPORTED_MEDIA_TYPE`.
- **Notes:** `hidden_at IS NULL` is part of the target: a hidden screenshot is one no reader can see, so a report on one is a stale client. The uploader is refused (`OWN_SCREENSHOT`) because they have a delete instead, which is faster and permanent. Upserts on `(screenshot_id, reporter_user_id)`: a repeat **while the report is open** corrects the reason, and a repeat **after an admin resolved it** does nothing — the image has not changed, so re-reporting is re-litigating a closed decision, which is the reporter-side half of "no appeal path". The response is identical in all three cases, deliberately: a caller who could tell them apart could read a moderation decision off it. The hourly ceiling is charged **on reports that landed**, unlike the upload attempt counter — these rows *are* the reports' accountability record and are `KEEP_FOREVER`, so a row per attempt that wrote nothing would accumulate in a list nothing prunes and would read as a report that was never filed. Writes a `screenshot_report` audit event (`KEEP_FOREVER`) only when the upsert wrote, so the dropped repeat above records nothing and spends no slot — which the response still does not reveal.

---

## Guides — `/v1/guides/*`

User guides (issue #401): formatted text with inline screenshots, written by any signed-in user and published publicly after an automatic text gate. Handlers in `cloud/src/guides/`; schema in migration `0059`.

A guide has two document slots. Autosave writes the **working** copy and is never classified. Publishing runs the text gate over the working copy and, if it passes, copies that text to the **published** slot. A refused publish of changes leaves the published version live. Documents are Tiptap JSON, validated by a hand-written valibot schema keyed by the shared node and mark list in `src/lib/guides/content.ts`; the stored document is the schema's output, so attributes it does not name (a link's `target`/`rel`/`class`, an image's `alt`/`title`, a table cell's `colwidth`/`align`, and its spans once checked) are dropped.

Allowed content: paragraphs, headings (levels 2 and 3), bullet and ordered lists, blockquotes, horizontal rules, hard breaks, images and tables; bold, italic and links. A table is `table` > `tableRow` > `tableCell`, every row with the same number of cells; a cell holds paragraphs only, and its `colspan` and `rowspan` must be 1 when present. The first row is the header, by position. A link `href` must be `http` or `https`. An image `src` must be `{SCREENSHOT_BASE_URL}/guides/{guide_id}/{image_id}.webp` and name an image row of that guide. Limits: title ≤ 100 characters, text ≤ 30,000 characters (text nodes only), 20 images per guide, 10 unpublished drafts per account, nesting ≤ 24 levels, autosave body ≤ 1 MiB.

### `POST /v1/guides`
Start a draft with an empty working copy.

- **Auth:** Session.
- **Body:** JSON `{ title? }` (trimmed, ≤ 100 characters; may be empty).
- **Response 201:** `{ guide: OwnGuide }` — `{ guide_id, slug: null, title, rev, updated_at, doc, published: null, has_unpublished_changes: true }`.
- **Errors:** `401 UNAUTHORIZED`, `409 GUIDE_DRAFT_LIMIT` (10 unpublished drafts), `400 INVALID_BODY` / `INVALID_JSON`, `415 UNSUPPORTED_MEDIA_TYPE`.
- **Notes:** The drafts cap is a `WHERE` on the INSERT, so two concurrent creates can't race past it.

### `GET /v1/guides`
The home page's guides panel.

- **Auth:** None, and no session is read.
- **Response 200:** `{ guides: [{ guide_id, slug, title, excerpt, first_published_at, featured, author: { user_id, display_name, slug, avatar_url } }] }` — at most 6.
- **Notes:** Featured guides first, newest star first, then the newest by **first** publish, so republishing a guide does not move it to the top. `excerpt` is the first ~180 characters of the published text, without the title or link URLs, cut at a word. Outside every read budget, edge-cached 60s (`s-maxage`), no browser cache. Best-effort: a D1 failure answers an empty list with `private, no-store`, so the failure is not stored for other visitors.

### `GET /v1/guides/by-slug/:slug`
One published guide, as its page renders it.

- **Auth:** None. The session is read only to tell the author apart.
- **Path:** `slug` — set at first publish from the title and never changed after.
- **Response 200:** `{ guide: { guide_id, slug, title, doc, published_at, first_published_at, featured, author: { user_id, display_name, slug, avatar_url } } }` — the published slot only.
- **Errors:** `404 NOT_FOUND` (no such slug, a draft, or taken down).
- **Notes:** Edge-cached 60s, which is also how long a taken-down or deleted guide can still be served from the edge. The author's own read is `private, no-store` with `Vary: Cookie, Origin`, so a publish shows them the version they just published. `featured` is sent to every viewer, like the screenshot payloads' `featured`, for the site admin's control on the page.

### `GET /v1/users/:user_id/guides`
One author's published guides, newest first publish first — the profile **Guides** tab as a visitor sees it. The author's own tab reads [`GET /v1/users/me/guides`](#get-v1usersmeguides), which includes drafts.

- **Auth:** None, and no session is read.
- **Path:** `user_id` (21-char).
- **Response 200:** `{ guides: [{ guide_id, slug, title, excerpt, first_published_at }] }` — the published slot's title, and `excerpt` as on [`GET /v1/guides`](#get-v1guides).
- **Notes:** Ordered by **first** publish, the home panel's order. Outside every read budget, edge-cached 60s (`s-maxage`), no browser cache. Uncapped; the publish caps bound it. An unknown user id answers an empty list rather than `404`. Whether a visitor sees the tab at all is [`GET /v1/users/:user_id`](#get-v1usersuser_id)'s `has_guides`, which applies this same rule.

### `GET /v1/guides/:id`
The author's own guide, for the editor: the working copy and whether and when it is published.

- **Auth:** Session + author. Anyone else, no such guide, or taken down → `404` (does not distinguish).
- **Response 200:** `{ guide: OwnGuide }` — `{ guide_id, slug, title, rev, updated_at, doc, published, has_unpublished_changes }`.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND`.

### `PATCH /v1/guides/:id`
Autosave the working copy.

- **Auth:** Session + author.
- **Body:** JSON `{ title, doc, rev }` — `rev` is the working revision the edit was made from.
- **Response 200:** `{ rev, updated_at }`.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND`, `409 STALE_DRAFT` (the working copy was saved since `rev`, from another tab or device), `400` (`INVALID_GUIDE`, `GUIDE_TOO_LONG`, `UNKNOWN_IMAGE`, `INVALID_BODY`, `INVALID_JSON`), `413 BODY_TOO_LARGE` (over 1 MiB, declared or read), `415 UNSUPPORTED_MEDIA_TYPE`.
- **Notes:** Never classified: drafts are the author's own and the gate runs on publish. The `rev` check is in the UPDATE, so a stale tab is refused rather than overwriting newer text.

### `DELETE /v1/guides/:id`
The author removes their guide, published or not. Permanent.

- **Auth:** Session + author.
- **Response 200:** `{ ok: true }`.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND` (including a taken-down guide).
- **Notes:** The row first, then every object under `guides/{guide_id}/` out of R2 and purged from the edge. Writes a `guide_delete` audit event (90-day retention). The guide's rows in `guide_publishes` stay, so a deleted guide's publishes still count against the author's caps.

### `POST /v1/guides/:id/publish`
Run the text gate over the working copy and, if it passes, publish it.

- **Auth:** Session + author.
- **Body:** JSON `{ rev }` — the working revision the author is looking at.
- **Response 200:** `{ guide: OwnGuide }`, with `slug` set and `published` filled.
- **Errors:** `401 UNAUTHORIZED`, `403 TERMS_NOT_ACCEPTED`, `404 NOT_FOUND`, `409 STALE_DRAFT`, `400` (`TITLE_REQUIRED`, `EMPTY_GUIDE`, `INVALID_BODY`), `429` (`RATE_LIMIT_GUIDE_PUBLISH` attempts per hour, `GUIDE_DAILY_LIMIT` and `GUIDE_MONTHLY_LIMIT` for new guides, `GUIDE_UPDATE_LIMIT` for publishes of changes), `422 GUIDE_REJECTED` — carries `{ questions: string[] }`, the questions that tripped, and a message naming them for the author, `429 RATE_LIMIT_AI_BUDGET` or `RATE_LIMIT_CLASSIFIER_DAILY` once the month's AI budget or the classifier's daily ceiling is spent (see the `ai_usage` bucket under [Rate limiting](#rate-limiting)), `503 CLASSIFIER_UNAVAILABLE`.
- **Notes:** Order: terms, the guide and its revision, title and text, the caps, then the classifier. Clef is asked five nouls in one pass over the guide flattened to plain text (`src/lib/guides/flatten.ts`: title, text nodes, link URLs), sent as `state: { context, guide }` (`cloud/src/guides/clef.ts`). They are conjunctive and there are two outcomes: pass publishes, any failing question refuses. There is no review band and no admin queue for text. The gate **fails closed**: a classifier error is a `503` and nothing changes. The text that was classified is the text that is published, so an autosave landing during the call does not reach readers unclassified. A first publish sets `slug` from the title (`-2`…`-5`, then a random suffix, on collision; `mine`, `edit` and `new` are reserved) and it never changes after. Caps, each a wrangler var: `NEW_GUIDES_PER_DAY` (1) and `NEW_GUIDES_PER_30_DAYS` (5) count first publishes that landed, `GUIDE_UPDATES_PER_DAY` (10) publishes of changes that landed, and `GUIDE_PUBLISH_ATTEMPTS_PER_HOUR` (20) every attempt that reached the classifier, which is what bounds classifier spend on refused text. All four read `guide_publishes` (pruned at 35 days). A publish writes a `guide_publish` audit event (90-day retention).

### `POST /v1/guides/:id/images`
Upload an image into a guide.

- **Auth:** Session + author.
- **Body:** `multipart/form-data` — `image`, the stored WebP variant game screenshots use (≤ 4 MiB, ≤ 2,097,152 px). There is no minimum size.
- **Response 201:** `{ image: { image_id, url, width, height } }` — `url` is the `src` the editor inserts.
- **Errors:** `401 UNAUTHORIZED`, `403 TERMS_NOT_ACCEPTED`, `404 NOT_FOUND`, `409 GUIDE_IMAGE_LIMIT` (20 per guide), `429 RATE_LIMIT_GUIDE_IMAGE_UPLOAD` (`PER_USER_GUIDE_IMAGES_PER_HOUR`, 40), `400` (`INVALID_FORM`, `MISSING_IMAGE`, `EMPTY_IMAGE`, `INVALID_IMAGE`), `413 IMAGE_TOO_LARGE`, `422 GUIDE_IMAGE_REJECTED` — carries `{ questions }`, `429 RATE_LIMIT_AI_BUDGET` or `RATE_LIMIT_CLASSIFIER_DAILY` once the month's AI budget or the classifier's daily ceiling is spent (see the `ai_usage` bucket under [Rate limiting](#rate-limiting)), `503 CLASSIFIER_UNAVAILABLE`, `500` (`R2_FAILED`, `D1_FAILED`).
- **Notes:** Screened by the screenshot gate (`cloud/src/screenshots/clef.ts`, `screenImagePart`) without its 400 px long-edge floor, because the article renders the image at its own size and has no tile to fill. Only an accept is stored: an image in the review band is refused rather than queued, because guide text has no review step and an image waiting on one would be a hole in a published guide. Stored at `guides/{guide_id}/{image_id}.webp` in `SCREENSHOT_BUCKET` and served from the same image host as screenshots, with no thumbnail transformation. The cap counts stored rows, including an image the author removed from the text: the nightly sweep (`cloud/src/guides/sweep.ts`) deletes and purges images a day old that neither document references, which frees the slot.

### `GET /v1/guides/:id/export`
The author's own copy of their guide (issue #447): the working copy as Markdown, with its images.

- **Auth:** Session + author. Anyone else, no such guide, or taken down → `404` (does not distinguish), as on [`GET /v1/guides/:id`](#get-v1guidesid).
- **Response 200:** `application/zip`, `Content-Disposition: attachment` naming `<slug>.zip` (a draft: its title's slug, or `guide`), `Access-Control-Expose-Headers: Content-Disposition`, `Cache-Control: private, no-store`. The ZIP holds `<slug>.md` and the images the working copy references as `images/<image_id>.webp`, linked from the Markdown by relative path.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND`, `429 RATE_LIMIT_GUIDE_EXPORT` (`GUIDE_EXPORTS_PER_HOUR`, 30).
- **Notes:** The working copy, not the published one: it is what the editor shows, and a draft has no other. No `rev` is sent, so a tab that another tab has saved past exports the newer text. The Markdown is written by `src/lib/guides/markdown.ts`, whose header lists what Markdown cannot hold and what is written instead (a resized image is an `<img>` tag, an ordered list's marker type is dropped, empty paragraphs are dropped, a table is a GFM table). The archive is streamed one image at a time and the images are stored, not deflated; an image read that fails after the response has started errors the stream rather than the status. An image whose object is missing from the bucket is left out of the ZIP and logged as `guide_export_image_missing`, and the Markdown still links it. Writes a `guide_export` event (24-hour retention), which is the counter.

### `POST /v1/guides/:id/report`
A signed-in viewer reports a published guide.

- **Auth:** Session.
- **Body:** JSON `{ reason }`, one of `not_old_world`, `profanity`, `abuse`, `sexual_content`, `advertising`, `personal_information`, `other` (`src/lib/guides/report-reasons.ts`).
- **Response 200:** `{ ok: true }`.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND` (no such guide, a draft, or taken down), `409 OWN_GUIDE`, `429 RATE_LIMIT_GUIDE_REPORT` (`PER_USER_GUIDE_REPORTS_PER_HOUR`, 20), `400 INVALID_BODY` / `INVALID_JSON`, `415 UNSUPPORTED_MEDIA_TYPE`.
- **Notes:** The screenshot report's shape: one open report per reporter per guide, a repeat while open corrects the reason, a repeat after resolution does nothing, and the response is the same in every case. Writes a `guide_report` event (`KEEP_FOREVER`) only when the upsert wrote, which is also what the hourly ceiling counts.

---

## Collections — `/v1/collections`

### `GET /v1/collections`
List a user's collections + scope counts.

- **Auth:** Public (owner extras) with `?user_id`; Session required without it. A non-owner viewer gets `collections: []` and public-only `scope_counts`.
- **Query:** `user_id` (21-char, optional).
- **Response 200:** `{ collections: [{ collection_id, name, is_default, game_count }], scope_counts: { all, public, vs_ai, mp, tournament } }`.
- **Errors:** `400 INVALID_USER_ID`, `401 UNAUTHORIZED`.

### `POST /v1/collections`
Create a collection.

- **Auth:** Session.
- **Body:** `CreateCollectionSchema` — `{ name: string }` (trimmed, 1–64).
- **Response 201:** `{ collection_id, name, is_default: false, game_count: 0 }`.
- **Errors:** `401 UNAUTHORIZED`, `400` (`INVALID_JSON`, `INVALID_BODY`), `409 DUPLICATE_NAME`, `500 INSERT_FAILED`.

---

## Users & profiles

### `GET /v1/users/search`
Autocomplete users (for slot creation).

- **Auth:** Session.
- **Query:** `q` (trimmed, lowercased, 1–32; results only when ≥2 chars), `limit` (1–20, default 10).
- **Response 200:** `{ users: [{ user_id, discord_id, discord_username, display_name }] }` (empty when `q<2`).
- **Errors:** `401 UNAUTHORIZED`, `429 RATE_LIMIT_USER_SEARCH` (60/hr per user), `400 VALIDATION_ERROR`.
- **Notes:** Only these four identity fields — no email, avatar, or timestamps.

### `GET /v1/users/public-search`
Find players by name — the "Players" group in the header search.

- **Auth:** Session (any logged-in user). Anonymous search stays gated to keep user enumeration behind a login.
- **Query:** `q` (trimmed, lowercased, 1–32; results only when ≥2 chars), `limit` (1–20, default 10).
- **Response 200:** `{ users: [{ user_id, display_name, slug: string|null, avatar_url }] }` (empty when `q<2`).
- **Errors:** `401 UNAUTHORIZED`, `429 RATE_LIMIT_USER_SEARCH_PUBLIC` (300/hr per user), `400 VALIDATION_ERROR`.
- **Notes:** **No `discord_username` — neither returned nor matchable.** Matching is on `display_name` + `alias` + `slug` only, so the endpoint can't confirm a Discord-handle prefix, and no `discord_*` field appears in the response. (`avatar_url` is a `cdn.discordapp.com` URL, so it carries the user's `discord_id` in its path — as every public avatar payload does; that's the cost of rendering an avatar, and the handle is what the PII stance protects.) `q` is matched as a literal: `%` and `_` are escaped, so a wildcard query can't widen the prefix lookup into a directory sweep. Results are scoped to users who made something public — a profile slug, a public game, a tournament slot, or a linked video channel; a user with none of those is absent from every result. Because slugs are now derived at signup rather than claimed, that first leg is true for nearly every account, so in practice this reaches anyone whose display name slugified — the same accepted consequence as `/u/<slug>` being an account-existence oracle. It publishes nothing a display-name prefix match didn't already, and the other three legs still carry the accounts no slug reached. Distinct from `GET /v1/users/search`, which serves the admin autocomplete and returns the Discord fields the slot pre-link needs.

### `GET /v1/users/:user_id`
Public profile + all-time summary.

- **Auth:** Public (owner extras) — the owner's summary includes private games; others/anon see public-only.
- **Path:** `user_id` (21-char).
- **Response 200:** `{ user_id, display_name, avatar_url, slug: string|null, summary: { total_games, win_rate: number|null, favorite_nation: string|null, favorite_day_of_week: number|null }, channels: { platform, channel_url }[], tournament_participant: boolean, has_screenshots: boolean, has_guides: boolean, has_achievements: boolean }`.
- **Errors:** `404 NOT_FOUND`.
- **Notes:** `slug` is the user's profile URL (`/u/<slug>`), null when they have none — see [Profile slugs](#profile-slugs). Summary is all-time over all saves (ignores any scope selector). `channels` are the user's linked video/stream channels (public) — drives whether the profile shows the "Videos" tab. `tournament_participant` plays the same role for the "Tournaments" tab: true when the user has a match attributable to them (same rule `GET /v1/users/:user_id/tournaments` uses — report-time snapshot for a decided match, live slot per side otherwise, byes excluded) **or** has cast a match sitting, so a dedicated caster who never plays still gets the tab. Holding a slot is deliberately not the test: a seat before round one renders nothing, and a substituted-out player holds no slot yet keeps every match they played. `has_screenshots` is the third of these, for the "Screenshots" tab: an `EXISTS` over the screenshots **this viewer** can see, applying the same rule that [`GET /v1/users/:user_id/screenshots`](#get-v1usersuser_idscreenshots) does — so an account whose only upload is sitting in the classifier's review band gets the tab when it is reading its own profile, and nobody else gets an empty one. It costs no extra session read, since the owner comparison above has already made one. `has_guides` is the fourth, for the "Guides" tab: an `EXISTS` over the user's published guides, applying the same rule that [`GET /v1/users/:user_id/guides`](#get-v1usersuser_idguides) does. It does not vary by viewer, because the owner gets the tab whatever it says: the tab is where they start a guide. `has_achievements` is the fifth, for the "Achievements" tab: an `EXISTS` over the achievements the uploader's seat earned in the games **this viewer** can see, applying the same rule that [`GET /v1/users/:user_id/achievements`](#get-v1usersuser_idachievements) does under the `all` scope. Every other scope is a subset of `all`, so a false flag means the tab would be empty under every scope, and the flag does not move with the scope selector. All five are flags only; the tabs' payloads load lazily from their own endpoints.

### `GET /v1/users/by-slug/:slug`
The same public profile, resolved by the user's slug — what `/u/<slug>` reads.

- **Auth:** Public (owner extras) — identical to `GET /v1/users/:user_id`; no rate limit either, for the same reason.
- **Path:** `slug` — 3–30 chars, `^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$`.
- **Response 200:** the same payload as `GET /v1/users/:user_id`, field for field — one shared builder assembles both, so the two can't drift.
- **Errors:** `404 NOT_FOUND` — unknown slug, and equally a malformed one (the route pattern admits only the stored lowercase shape, so anything else never matches a route).
- **Notes:** No case folding: `/u/Foo` is a miss, not a redirect, so each user has exactly one canonical URL. `/users/<user_id>` remains a permanent permalink and keeps serving every profile, slug or not — and a slug that has been released or renamed away 404s here, since it is only ever the current holder's.

### `GET /v1/users/:user_id/stats`
User-corpus aggregate stats bundle.

- **Auth:** Public (owner extras) — owner (`self`) corpus includes private games; visitor/anon forced to public.
- **Path:** `user_id` (21-char).
- **Query:** `scope` (default `all`; `public`|`vs_ai`|`mp`|`tournament`|`<collection_id>`; collection and `public` narrowing are owner-only).
- **Response 200:** `ChartBundle` — `ChartBundleCore` (meta, summary, `turnLength`, nations, win rates, starting-leader archetype/trait win rates, wonder build/timing stats, yield curves, law/tech timing…) plus the user-only extension: `win_rate`, `games_with_outcome`, `summary.top_nation`/`top_archetype`, and `save_dates` (the Overview calendar; user-only since bundle schema 9, along with the removal of `favorite_day_of_week` — the profile card's copy of that comes from `GET /v1/users/:user_id`, not here).
- **Errors:** `400 INVALID_USER_ID`, `404 NOT_FOUND`.
- **Notes:** KV-cached, keyed on `{ user_id, viewerScope, scope, parser_version }`.

### `GET /v1/users/:user_id/stats/records`
The record boards over the same corpus — feeds the profile Stats view's "Records" tab, which fetches when it opens.

- **Auth / Path / Query:** identical to `GET /v1/users/:user_id/stats` — one handler preamble serves both, so the owner/visitor rules and `?scope=` can't drift between them.
- **Response 200:** `RecordsBundle` — `records` (series → board → the top ten rows, biggest first), `recordGames` (per game: `turns` and the record holders' seats, nation + the handle the save records — no other seat, and never `online_id`), `recordCounts` (how many seats each board drew on).
- **Errors:** `400 INVALID_USER_ID`, `404 NOT_FOUND`.
- **Notes:** Its own KV entry under the bundle's key plus a `:records` segment, so both expire together and one prefix walk invalidates both. Off the bundle because the rows are ~60-70 KB gzipped on top of a 154 KB payload that every stats request pays for, and only this tab reads them. A miss on either key builds both — the records are folded out of the same pass over `game_player_turn` that builds the yield bands — so the second fetch is a KV read, not a second aggregation.

### `GET /v1/users/:user_id/achievements`
The achievements the user earned across their uploads — the profile "Achievements" tab, which fetches when it opens.

- **Auth:** Public (owner extras) — the same corpus rule as `GET /v1/users/:user_id/stats`: the owner's includes private games, a visitor's or anonymous reader's is public games only.
- **Path:** `user_id` (21-char).
- **Query:** `scope` — as `GET /v1/users/:user_id/stats`.
- **Response 200:** `{ achievements: [{ achievement, game_count, first: { game_id, game_name, display_name, user_nation, total_turns, save_date, turn } }] }`, one entry per achievement zType, ordered by zType. `game_count` is how many in-scope games earned it; `first` is the earliest of them by `save_date` (a game with none sorts last), with the raw title fields `formatGameTitle` reads. `turn` is the turn the game logged the achievement, and null when the save still held it queued for delivery, which records no turn. Empty when nothing in scope earned one.
- **Errors:** `404 NOT_FOUND`.
- **Notes:** Read from `player_achievements` (migration 0063), indexed from the blob's `player_achievements` at upload and reindex. That field is PARSER_VERSION 2.32.0+, so a game parsed earlier contributes nothing until it is reparsed; a reindex cannot add it. Only the uploader's seat counts, so an observer upload contributes nothing. "Earned" means awarded in that game, not a first unlock: the parser reads both the ids the save still holds queued and the delivered ones its log records. No read budget, like the stats bundle, and no cache: it is one grouped SELECT over the user's own games. Whether the tab renders at all is [`GET /v1/users/:user_id`](#get-v1usersuser_id)'s `has_achievements`, which applies this same rule under the `all` scope against the same viewer.

### `GET /v1/users/:user_id/videos`
The profile "Videos" tab: the user's own featured videos first, then recent uploads merged across their linked channels — newest first within each half.

- **Auth:** Public — channels, their videos and the owner's featured set are all user-published; no PII, same for every viewer. The promotion is part of what this read answers rather than something the page computes, so a signed-out visitor gets the owner's picks at the front too.
- **Path:** `user_id` (21-char).
- **Response 200:** `{ videos: { id, title, url, thumbnail_url: string|null, published_at, platform, duration_seconds: number|null }[] }` (empty when the user has no linked channels). For live content `published_at` is when the broadcast aired, not when its VOD was later published — see the note below. `duration_seconds` is the runtime; see [Video runtimes](#video-runtimes) for when it is null.
- **Notes:** The featured half is D1 rows written by [`POST /v1/auth/featured-videos`](#post-v1authfeatured-videos) — snapshots, so a featured video stays on the tab after it drops out of its channel's feed, and `duration_seconds` is null on those entries. Rows the owner has taken down are excluded (`unfeatured_at IS NULL`, the same filter their own list applies), so the tab and the Featured tab on `/account` can't disagree. Where a featured video is still in the feed, the snapshot is what renders and the feed's copy is dropped, so it appears once. The 24-video cap applies after the promotion. Per-channel KV cache, stale-while-revalidate (serves cached instantly, refreshes in the background past a 1h soft TTL). YouTube videos come from the unauthenticated channel RSS feed. That feed dates live content by its VOD publish instant, which runs hours (routinely a calendar day) after the broadcast, so when `YOUTUBE_API_KEY` is configured each refresh spends one further quota unit on `videos.list` (`part=liveStreamingDetails,contentDetails`) to re-date broadcasts to `liveStreamingDetails.actualStartTime` and re-sorts. The same call returns each video's runtime, so `duration_seconds` costs no extra quota. Without the key the feed's own dates stand. A refresh whose `videos.list` call fails is served but not cached, so the feed dates never persist past that one response.

### `GET /v1/users/:user_id/tournaments`
One player's whole tournament record — played + upcoming matches, and cast appearances — for the profile "Tournaments" tab.

- **Auth:** Public — tournament reads already are, tournament-linked saves are forced public, and casters are already credited publicly on the tournament stats page.
- **Path:** `user_id` (21-char).
- **Response 200:** `{ user_id, tournaments: [{ tournament_id, slug, name, status, signups_open, division_a_name, division_b_name, map_pool }], matches: TournamentMatch[], casts: (TournamentMatch & { part_id })[], slot_labels, slot_user_ids, slot_slugs, slot_avatars }`.
- **Errors:** `429 RATE_LIMIT_TOURNAMENT_VIEW` (shares the per-IP tournament-view budget).
- **Notes:** Match attribution prefers the report-time occupant snapshot for decided matches, so a substitution never reassigns a played match to the substitute; it falls through to the live slot per side when the match is still pending **or** when that side's snapshot is null (the occupant hadn't claimed their slot at report time), matching the render layer's rule. `tournaments` is the index both sections group under, carrying only the per-tournament context the shared match table renders from — a tournament the player holds a seat in but has no match or cast for does not appear, so a setup-phase tournament (which has no rounds) never does. The setup gate still applies, same as every per-tournament read. `status` + `signups_open` are the pair every tournament surface renders its status chip from. Byes are excluded. The four admin-only `slot_a/b_discord_*` fields are **absent** from every match here, not null. `slot_labels`/`slot_user_ids`/`slot_slugs`/`slot_avatars` carry live per-slot identity, which the pending (upcoming) rows render — and link — from. `slot_user_ids` exposes nothing new: the same ids already ship on every row as `slot_a/b_user_id`; `slot_slugs` is what lets a pending row's link skip the `/users/<id>` redirect.

### `GET /v1/creator-videos`
Cross-creator home feed — the newest uploads across all users' linked channels, merged newest-first for the home page's "Latest from creators" strip.

- **Auth:** Public — channels and their videos are user-published; no PII, same for every viewer.
- **Response 200:** `{ videos: { id, title, url, thumbnail_url: string|null, published_at, platform, duration_seconds: number|null, user_id, display_name, slug: string|null, avatar_url }[] }` (each video carries its creator; empty only when no channel has recent uploads).
- **Notes:** Cached as one pre-assembled KV entry, stale-while-revalidate (mirrors the per-channel cache): fresh served as-is, stale served instantly while a background task re-assembles it, cold miss built synchronously and cached so the first request already returns the feed. The cold build's per-channel fetches run in parallel over mostly-warm caches (at worst one RSS fetch per channel, plus one `videos.list` call where a key is configured). Capped at 12, matching the home strip (which merges this feed with `GET /v1/tournament-videos`, capped to match). Underlying per-channel data is the same SWR cache as `GET /v1/users/:user_id/videos`, including its broadcast-date correction — so a cast is placed and labelled by when it aired.

### `GET /v1/tournament-videos`

Cross-tournament home feed — the newest uploads across every visible tournament's admin-set playlist, merged newest-first. The home page interleaves these with `GET /v1/creator-videos` into one strip.

- **Auth:** Public — the same admin-set playlists each tournament's own Videos tab already serves to anyone; no PII, same for every viewer. Outside the per-IP tournament-view budget (no `429` here): every home page load would otherwise spend a slot on a strip nobody navigated to.
- **Response 200:** `{ videos: … }` — entries carry the same three-way uploader attribution as `GET /v1/tournaments/:id/video-archive` (linked Per-Ankh user → `user_id`/`display_name`/`slug`/`avatar_url`; unlinked YouTube channel → `uploader_name`/`uploader_url`; neither → the bare video). Empty when no visible tournament has a playlist.
- **Notes:** Which tournaments contribute is read from D1 per request, so a newly-set playlist appears without an invalidation step; visibility is viewer-independent (anything past `setup`, plus `setup` with `signups_open=1`) because the response is shared-cacheable. Playlist videos come from the same per-playlist KV entries (SWR) as the per-tournament read, so a home request is one D1 read plus mostly-warm KV reads. Distinct playlist ids only — two tournaments sharing a playlist fetch it once — and a video listed on two playlists collapses to one entry. Capped at 12, matching the strip. **Unfiltered**, unlike the creator feed's Old World title filter: an admin curated the playlist for that tournament, and match VODs rarely name the game. Edge-cached 60s (`s-maxage`), no browser cache.

### Video runtimes

Every video payload carries `duration_seconds: number | null` — the runtime, or null when it isn't known.

It is null in four cases, and they are worth telling apart:

- **No `YOUTUBE_API_KEY`.** The free RSS feeds state no length, so every keyless path returns null for every video.
- **A broadcast still running.** `videos.list` reports `P0D` for these; that is parsed as null rather than 0, so "not over yet" never reads as "zero length".
- **A degraded enrichment.** A `videos.list` batch that fails leaves its videos with feed dates and null runtimes. Such a response is served but never cached (`UncacheableVideos`), so the null does not persist past that one request.
- **Featured videos.** `GET /v1/featured-videos` and `GET /v1/admin/featured-videos` serve D1 snapshots taken when a video was starred, and that table has no duration column — so these are null for every featured video, not merely unknown for some. The same holds for the owner-featured rows on `GET /v1/auth/featured-videos` and at the front of `GET /v1/users/:user_id/videos`.

The value costs no extra quota: it rides on the `videos.list` call that already runs to re-date live broadcasts to their air time.

### `GET /v1/featured-videos`

The site-admin featured set (see [Site admin: featured videos](#site-admin-featured-videos--v1adminfeatured-videos)), newest video first. The home page puts these at the front of its Recent Videos strip, ahead of the merged creator and tournament feeds — starring a video promotes it rather than giving it a tile of its own; the writes that curate it stay admin-only.

- **Auth:** Public — the same videos, and the same uploader identity, the creator strip and tournament playlists already serve to anyone. Outside the `anon_read` budget (no `429` here), like both sibling video feeds.
- **Response 200:** `{ videos: FeaturedVideo[] }` — the same three-way uploader attribution as [`GET /v1/admin/featured-videos`](#get-v1adminfeatured-videos). Empty when nothing is featured.
- **Notes:** Read straight from D1 — the set is a small curated table, not a platform fan-out, so there's no KV layer. Ordered `published_at DESC` (the video's own date, not when an admin starred it) and capped at 12, matching the strip. Edge-cached 60s (`s-maxage`), no browser cache, so a newly-starred video shows up within that minute on reload rather than waiting out a browser TTL. Best-effort: a D1 failure answers an empty feed rather than 500-ing the home page.

---

## Global stats — `/v1/stats`

### `GET /v1/stats`

The chart bundle over the **whole public corpus** — the same catalog `GET /v1/users/:user_id/stats` renders for one library, run across everyone's public games.

- **Auth:** Session. Not because the payload is viewer-dependent — it is not: `is_public = 1` is the whole visibility rule, and it already covers both "public because the uploader said so" and "public because it is a tournament game" (a tournament-linked upload is forced public), so every signed-in caller reads the same bytes. The session gates who may spend a whole-corpus aggregation, and it is checked before the rate limit, so a refused call spends no budget. Scraper User-Agents are exempt from the budget but not from the gate, so link-preview bots get `401` here.
- **Query:** `slice` (default `duel`; `all`|`duel`|`ffa`|`single_player`), `nation` (a nation zType, e.g. `NATION_ROME`; default none) and `period` (default `all`; `all`|`12m`|`6m`). All three parse forgivingly like `?scope=` elsewhere — an unknown slice falls back to the default, an unknown nation to no facet and an unknown period to all-time, so a stale bookmark degrades to a neighbouring view instead of `400`ing.
- **Response 200:** `ChartBundleCore` — the same shape `GET /v1/tournaments/:id/stats/games` returns. No `win_rate` / `top_nation`: this corpus counts every human seat, where those fields assume one focal player per game and would read ~50% by construction. No `save_dates` either, for a different reason — a calendar of every save on the site is not a chart, and it was the one bundle field whose size grew with the corpus rather than with the turn axis.
- **Errors:** `401 UNAUTHORIZED`, `429 RATE_LIMIT_GLOBAL_STATS`.
- **Notes:** The record boards are **not** in this payload — they have their own endpoint below. The slices are roster **compositions** — `duel` is exactly two players both human, `ffa` three or more humans, `single_player` exactly one — and they do **not** partition the corpus: a game with two humans and any AI matches none of them, so it appears only under `all`. A `nation` selection narrows twice, the games *and* the seats within them, so a Rome facet over a Rome-vs-Greece duel bands only the Roman's rows. `period` is the third facet and narrows the games only: it filters on `games.save_date` — when the game was **played**, not when it was uploaded — so an old save uploaded last week is old-meta evidence and falls outside a window. It says nothing about which seats are focal, since every seat of a recent game is a recent seat, and a game with no `save_date` is not datable and drops out of every window while still counting under `all`. KV-cached, keyed on `{ slice, nations, period, parser_version }`, with all 56 all-time selections warmed nightly by cron (one pattern per slice); a narrowed window is built on demand and then cached for 24h with serve-stale behind it. The key carries the period **token**, not its resolved cutoff date, so the window's opening edge can trail the clock by up to a cache lifetime — keying on the date would roll the key daily and defeat serve-stale for a distinction "the last six months" is not making. A miss computes in the request and never refuses; across a parser-version bump the previous entry is served stale while the new one rebuilds in the background, but never across a `BUNDLE_SCHEMA_VERSION` bump — that changes the bundle's shape. Edge-cached 60s (`s-maxage`), no browser cache.

### `GET /v1/stats/records`

The record boards over the same selection — feeds the `/stats` "Records" tab, which fetches when it opens.

- **Auth / Query:** identical to `GET /v1/stats` — same session gate ahead of the budget, same `?slice=` / `?nation=` / `?period=` parsed the same forgiving way, and the same `global_stats_view` budget. One preamble serves both payloads, so a change to who may spend a whole-corpus aggregation lands on both.
- **Response 200:** `RecordsBundle` — the shape `GET /v1/users/:user_id/stats/records` returns, over the public corpus.
- **Errors:** `401 UNAUTHORIZED`, `429 RATE_LIMIT_GLOBAL_STATS`.
- **Notes:** Its own KV entry (the bundle's key plus a `:records` segment) and its own edge-cache entry, warmed by the same nightly precompute and hourly warm. `buildGlobalSelection` writes the bundle and the records together, so the Records tab is served from cache in the steady state like every other tab. A records write can fail while its bundle write succeeds. The next Records tab read then misses and rebuilds both. Serve-stale across a parser bump works the same way and reaches only entries carrying the same payload segment. Edge-cached 60s (`s-maxage`), no browser cache.

### `GET /v1/home-summary`

The bundle fields the home page's stats panels draw, over the unfaceted `duel` slice — a trimmed, public projection of the entry [`GET /v1/stats`](#get-v1stats) serves signed-in visitors by default.

- **Auth:** Public. `/v1/stats` is session-gated on who may spend a whole-corpus aggregation; this endpoint can't spend one. It reads the precomputed KV entry and nothing else — its handler's env type carries no `SHARE_DB`, so it structurally cannot reach `buildChartBundle` — which is what makes an anonymous door onto the same numbers safe.
- **Response 200:** `{ summary: HomeStatsSummary | null }` — `summary` carries `nationWinRate`, `capitalFamilyWinRate` and `startingArchetypeWinRate`, and nothing beside them (not even `meta`: the corpus size and parser version are for a consumer that branches on them, and no home panel does). An envelope rather than a handful of nullable fields: one KV entry answers for all three, so they are present together or not at all. `null` on a cache miss, which the home page renders by dropping the whole stats region rather than showing empty charts.
- **Errors:** `429 RATE_LIMIT_HOME_SUMMARY`.
- **Notes:** Trimmed because the full bundle's bulk is `wonderStats` / `yieldCurves` / `lawTiming`, none of which home reads, and home is the page most likely to be a visitor's first byte of the site. Each field ships whole except `startingArchetypeWinRate`, which is floored at **50 games** server-side (`HOME_ARCHETYPE_MIN_GAMES`) — a correctness filter, not a presentation one: without it the panel shows a 73% win rate off eleven games. So home's archetype panel and `/stats`' show different rows for the same corpus, deliberately and without caveat text; `/stats` is the surface for the whole distribution. The row caps the panels apply (top 7, ranked by games played — which is also the number each row leads with) are the frontend's, so they move without a Worker deploy. Never computes on a miss. What keeps misses rare is the nightly precompute plus the hourly warm (`STATS_WARM_CRON`), which cover exactly the unfaceted slice this reads; across a parser-version bump it serves the previous entry stale, like `/v1/stats`, so a Worker deploy doesn't blank the home page's stats region until the warm runs. Nothing rebuilds behind the stale answer — this handler structurally cannot — so the warm cron is what ends that window. Its own `home_summary_view` bucket (600 reads/hr per IP), one slot per home page load. Edge-cached 60s (`s-maxage`), no browser cache.

---

## Ad-hoc queries — `/v1/query`

A **query builder over a semantic layer**, not a SQL console (issue #272). The client never writes SQL: it composes a typed selection from a catalog of dimensions and measures, and the Worker compiles that selection to one parameterized statement. It runs on D1, over ten game-derived tables: the eight D1 already projected, plus `player_units_produced` and `mercenary_events`. Migration 0057 added `player_units_produced` for the one acceptance question the other eight cannot answer — who produced the most of a given unit. That table was the whole of what that question took. The blob's `units_produced` was already parsed on every upload and already read by the challenge scorer, so a question about it was a migration rather than a catalog entry. Existing games get their rows when the admin reindex sweep runs. Migration 0067 added `mercenary_events`. It holds each mercenary event a seat was offered, and whether the seat took the unit. The table projects a blob field new in PARSER_VERSION 2.35.0, so a game parsed earlier needs a reparse to get its rows. A reindex does not add them.

Two properties follow from that shape rather than being enforced on top of it. **The catalog is the PII allowlist** — `player_name` is in it (it is already on screen in tournament match tables and the records boards), and `online_id`, `discord_id` and `email` are not, so a column absent from the catalog cannot be named by any selection; there is no query text to filter because there is no query text. And **no user-authored SQL reaches the engine**: every literal in the statement was written in `cloud/src/query/catalog.ts` and every value the caller chose is a bound parameter.

### `GET /v1/query/catalog`

The vocabulary a selection may be composed from, per source.

- **Auth:** Public. It is the same bytes for every caller — the columns are constant data and both rosters it reads are viewer-independent — so there is no aggregation to gate. On the `ad_hoc_query_view` budget even so, because reading those rosters is two D1 scans: an Explore load spends one of the 300 and each question after it spends one more.
- **Response 200:** `{ sources, rosters, limits }`. Each source carries `key`, `label`, `group` (the heading it sits under in the builder's source picker — sources sharing one are contiguous in the list, so a client groups them by walking it), and its `dimensions`, `measures` and `filters`. A dimension carries `key`, `label`, `type`, an optional `vocabulary` naming a value list, and — on the identity dimension — `key_columns`, the extra column keys its result rows carry. A measure carries `unit` (`match` | `save` | `seat` | `event`), saying what one counted or averaged thing is. A filter carries the `ops` it accepts (`in`, `not_in`, `gte`, `lte`). `limits` publishes the bounds the compiler applies.
- **A `vocabulary` is resolved from whichever side holds its values.** A zType roster — nations, laws, wonders, techs, units, mercenary events, family classes, the setup scales — lives in the client's own baked tables (`src/lib/generated/`), because shipping it here would be a second copy of data the frontend already carries. So does `game_mode`, whose three values the client already labels for the `/stats` slice selector (`$lib/stats/global-facets`), and so do the two other value lists that are not zType rosters: `turn_order`, the three positions the stats Turn order tab rows are (`$lib/stats/turn-order`), and `tournament_phase`, `swiss` and `championship`. `rosters` is the other half: `{ [vocabulary]: [{ value, label }] }` for the value lists only this side knows. Today that is `tournament`, whose entries are the tournaments with at least one completed match carrying a game, and `player`, whose entries are the accounts a seat in the public corpus resolves to. Both are scoped by the same predicate the filter compiles to, so every value offered can return a row. The player roster publishes `user_id` and effective display name for the population `GET /v1/stats/players` already serves anonymously. A vocabulary that is in neither place is a filter that takes a typed token, which is what `player_name` and the numeric columns do.
- **Notes:** Served rather than baked into the client, because a copy of the allowlist in the frontend would drift from the one the compiler enforces and the drift would surface as a picker offering a column that `400`s. Column expressions are never in the payload — the serializer picks fields rather than spreading entries. Two roster reads, charged to `ad_hoc_query_view` before either runs; `PLAYER_ROSTER_SQL` is the more expensive of them — a scan of `users` with a correlated scan of `player_summaries` per row — and a failed read serves the columns with an empty roster rather than a `500`, independently per roster. A filter whose roster arrives empty falls back to the typed token. Edge-cached 300s (`s-maxage`), no browser cache: it changes only when the Worker is deployed, a tournament's first match is reported or an account's first public game lands. The TTL is not what bounds the reads — route matching keys on the pathname alone, so `/v1/query/catalog?x=1` is its own cache entry and reaches the handler — which is what the per-IP budget is for.

### `GET /v1/query`

Run one composed question.

- **Auth:** Session. Not because the payload is viewer-dependent — it is not: `is_public = 1` is the whole visibility rule and the catalog is the whole column allowlist, so every signed-in caller composing the same selection reads the same bytes. The session gates who may spend an ad-hoc aggregation, and it is checked before the rate limit, so a refused call spends no budget.
- **Query:** `source` (required), `measure` (required), `dim` (comma-separated catalog keys, order significant, at most 3), `f` (repeatable, `key:op:v1,v2`), `sort` (`measure_desc` default | `measure_asc` | `dimension_asc`), `limit` (1–200, default 50).
- **Parsing is strict**, where `?slice=` and `?scope=` elsewhere are deliberately forgiving. The difference is which way a bad token fails: an unknown facet can fall back to a neighbouring view, but an unknown filter key could only be *dropped*, and dropping a filter widens the question — an answer over more games than were asked for reads exactly like the right answer. So an unknown source, measure, grouping, filter or operator is a `400` naming the key. A repeated grouping is a `400`, and so is a repeated filter **pair** — `f=nation:in:A&f=nation:in:B` compiles to `col IN (A) AND col IN (B)`, which matches nothing and reads like a result. The pair is (key, operator), so a window on one column (`total_turns:gte` with `total_turns:lte`) and an include beside an exclude are both two filters rather than a repeat. The one value clamped rather than refused is `limit`, which can only narrow to the cap the endpoint already has.
- **Response 200:** `{ selection, source, columns, rows, row_count, measure }`. `selection` is the canonical spelling of the question — params in a fixed order, filters and values sorted, defaults dropped — which is what makes two spellings of one question one edge-cache entry. `columns` names each column's `key`, `label`, `role` (`dimension` | `measure` | `key`) and `type`; `rows` is an array of objects keyed by those column keys, with the measure under `value`. The row cap is not reported back: `limit` is the caller's own parameter and the answer carries no truncation flag. `measure` echoes the chosen measure's `unit`.
- **Errors:** `401 UNAUTHORIZED`, `400 INVALID_QUERY` (the message names the key), `429 RATE_LIMIT_AD_HOC_QUERY`, `500 QUERY_FAILED`.
- **Bounds compile in.** Every selection is an aggregate over a `GROUP BY` — there is no raw-row projection in the grammar at all — so no expressible selection returns the whole of `game_player_turn`; the row cap is bound rather than interpolated; and the corpus (`is_public = 1`, challenge runs excluded, the same corpus the global stats slices cover) is not expressible and so cannot be turned off.
- **Every measure declares its unit.** Both players uploading one save makes two rows in `games`, so a count whose unit is a match dedupes on the save's own `xml_game_id`. The `seats` and `wins` units key on (match, seat), and an `event` unit keys on the source's own grain. `win_rate` is the `wins` count over the `seats` count, times 100, on the same key. It is the one ratio a selection can express. Getting this wrong is invisible in the output, which is why it is a property of the catalog entry rather than of the person asking.
- **An average and a sum run over one upload per match.** A count can say `DISTINCT`; `AVG` divides by however many rows it was handed and `SUM` adds them up, so the corpus is narrowed before either runs: of the uploads of one `xml_game_id`, the one that saw the most turns survives, and the lowest `game_id` breaks the tie. That is the rule the records boards already dedupe seats by (`dedupeSeatRecords`). Which aggregates need it is derived from the aggregate function (`needsOneUploadPerMatch`) rather than declared per entry, and a count, `MIN` or `MAX` does not — those answer the same whatever the row multiplicity. The symptom of a sum that skipped it would be that every duel's unit count is twice what it should be, which looks like a plausible number. The pick is made inside the corpus the question runs over, so a private upload cannot win it and take the match out of the answer with it. What it cannot see is a filter the uploads of one match disagree on: narrow to the upload that lost the pick and the answer covers neither. Of the 851 matches in the 2026-11-10 snapshot, 160 have more than one upload, and their disagreements are of two kinds. On 88 matches the uploads differ on `difficulty` and on one they differ on `victory_type` because one upload recorded the value and the other did not, which is a parser-version difference rather than two readings of the game. On 19 they differ on `played`, on six on `total_turns` and on two on `winner_nation`, where both recorded a value and the values are not the same. `composition`, `map_class`, `map_size` and `opponent_level` agree on every match, and a seat's columns follow the pick because it is made per match. The two game-grain filters issue #390 added disagree too. In the 2026-11-29 snapshot, 178 of 910 public matches have more than one upload. On 19 of them one upload is below parser 2.28.0 and stores a `NULL` `turn_style`, and another is at or above it and stores the value; on 9 of the 19 the pick is the `NULL` upload. `tournament_phase`, like `tournament`, selects the one upload a tournament match links: of the 122 games linked to completed matches, 10 lost the pick to another upload of the same match, so an average or a sum narrowed to a tournament leaves those 10 matches out.
- **Identity resolves in the catalog, once.** The `player` dimension keys on the account behind a seat: the uploader's own claimed seat, else an `online_id` that resolves to exactly one user (`UNAMBIGUOUS_ONLINE_ID_OWNERS_SQL` — an id two accounts claim credits nobody), which is the same definition the played-games leaderboard and the rating model read. It is also a filter, so a question can be narrowed to one person's games; its values are `user_id`s, which the `player` roster names. Narrowing on it is not the same as narrowing on who uploaded the save — an upload with no claimed seat credits nobody, and a seat whose `online_id` resolves is credited in a match somebody else uploaded. Grouping on `player_name` instead splits one person across spellings of their own name, which is free text out of a save file; both are in the catalog and labelled for the difference. A seat nothing resolves — an AI, or a human nobody has linked — is **dropped** from a question grouped on `player`, and excluded from one filtered on it by plain `IN`/`NOT IN` semantics. Dropped because the row is not an answer: every unresolved seat shares the one `NULL` key, so they arrive as a single group that names nobody and, under the default `measure_desc`, leads the ranking. In the 2026-11-10 snapshot that group held 702 of the 2,051 seats the `seats` measure counts — 116 distinct in-save names, 346 AI seats and 356 human ones — against 227 for the top account. The cost is that a `player` grouping does not sum to the seat total, and the response does not say how many seats were left out. A **value** dimension keeps its `NULL` row, which is the opposite call for the opposite reason: `difficulty` is unrecorded for 429 matches against 475 on `DIFFICULTY_MAGNIFICENT` in that snapshot, so omitting the row would read as Magnificent holding 475 of 510.
- **The `game_mode` filter is the roster's composition, not the `games.game_mode` column.** Its three values — `duel`, `ffa`, `single_player` — are the roster compositions the `/stats` slices cut the corpus by (`COMPOSITION_GAME_IDS_SQL`), so each compiles to that slice's subquery over `player_summaries` rather than to a comparison, and nothing is bound. `in` joins several values with `OR` and `not_in` with `AND`. The column of that name is the save's `@_GameMode` read verbatim — how the players connected — and it cannot tell a duel from an FFA: in the 2026-11-10 snapshot its 678 `NETWORK` games are 668 duels, four FFAs, four single-human games and two with two humans and AI beside them. It stays where it answers its own question (the game-detail Settings tab, and `remoteGameModeSql`) and is not in this catalog. So `game_mode` is also the one filter whose values are checked against a roster at the parse: every other value is compared against a column, where a token naming nothing selects nothing, but a composition value that names no fragment has no predicate at all, so `f=game_mode:in:NETWORK` is a `400`. The three compositions do not partition the corpus — a game with two humans and any AI beside them matches none of them, five games in that snapshot — which is why `game_mode` is a filter and not a grouping: a grouping would carry a `NULL` row for a bucket with no name.
- **The `tournament` and `tournament_phase` filters are subqueries over completed matches.** `tournament` takes a tournament id and compiles to `TOURNAMENT_GAME_IDS_SQL`, the games of that tournament's completed matches, which is the corpus that tournament's stats bundle covers. `tournament_phase` takes `swiss` or `championship` and compiles to `TOURNAMENT_PHASE_GAME_IDS_SQL`, the games of every completed match played in a round of that phase (`tournament_rounds.phase`), on the same played-match rule. Both values are bound, so an id or a phase that names nothing selects nothing. The two compose by `AND`, so `f=tournament:in:<id>&f=tournament_phase:in:championship` is one event's playoff matches. Both take `in` only.
- **Turn order is a seat's place in the first turn played in sequence** (issue #390). That turn is turn 1, or the first turn after the simultaneous turns when the Simultaneous Turns setting is on. `turn_order` groups a seat as `first`, `between` or `last` from `player_summaries.turn_position` and `turn_position_count`, through the expression the stats bundle reads (`turnOrderPositionSql`), so a seat is in the same row on both surfaces. Its `NULL` row is the seats with no position: a `TURNSTYLE_SIMULTANEOUS` game, a team game with no recorded style, or a game of more than two seats whose blob predates team data. `turn_style` is the game's setup value verbatim, `NULL` for a blob with no setup bag. Both are written at upload and backfilled by the admin reindex.
- **Notes:** A `not_in` filter takes plain SQL semantics: a row whose value is `NULL` satisfies neither `IN` nor `NOT IN`, so "nation is not Rome" does not return seats with no recorded nation. The access-log line carries the question's *shape* — `query_source`, `query_measure`, `query_dimensions`, `query_filters` — and never its values, since a filter on `player_name` carries a player's name. Edge-cached 60s (`s-maxage`), no browser cache. Not KV-cached: unlike the stats bundles there is no bounded keyspace to warm, so the edge entry is the whole of the caching.

### `POST /v1/query/ask`

Translate a question in plain language into a selection (issue #380). A Workers AI model reads the question and answers through one tool, with either a selection or an "unsupported" reply. The model never writes SQL: its selection goes through the same parse `GET /v1/query` applies to a hand-built URL, and the client navigates to the canonical selection this returns, which `GET /v1/query` then answers.

- **Auth:** Session, as for `GET /v1/query`: the session gates who may spend a model call.
- **Body:** `{ "question": string }`, trimmed, 1 to 300 characters (`ASK_QUESTION_MAX`, `src/lib/query/limits.ts`, which the input's `maxlength` reads too).
- **Response 200:** `{ selection }`, the canonical query string.
- **Errors:** `401 UNAUTHORIZED`; `400` for the body; `503 ASK_DISABLED` while the off switch is set; `503 ASK_UNAVAILABLE` when the switch cannot be read or the model call fails; `429 RATE_LIMIT_ASK_USER`, `RATE_LIMIT_ASK_IP`, `RATE_LIMIT_ASK_GLOBAL`, `RATE_LIMIT_ASK_BUDGET` once the month's AI budget is spent, or `RATE_LIMIT_ASK_DAILY` once Explore ask's daily ceiling is spent; `503 ASK_UNAVAILABLE` too when the budget cannot be read or the question's reservation cannot be written; `422 ASK_UNSUPPORTED` with the model's reason when the catalog cannot express the question; `422 ASK_UNMATCHED` when both attempts failed a check, with the second failure's message. Every refusal comes before the model call except the last two.
- **Checks on the model's answer.** `parseSelection`, then two checks the hand-built path does not need. Every enum value must be in its vocabulary's list (`src/lib/query/vocabulary-rosters.ts`, the module the builder's pickers read too): `parseSelection` accepts any token, because a token that names nothing selects nothing, and a model can send one (`UNIT_BALLISTAE`) that would read as "No games match". Player and tournament names are matched in Worker code against the served rosters (`PLAYER_ROSTER_SQL`, `TOURNAMENT_ROSTER_SQL`): an exact display name first, ignoring case, then a part of exactly one name; two accounts sharing a name are refused rather than picked between. The rosters are not in the prompt. A failed check is retried once with its message; the second failure is the `422`.
- **Off switch.** The `SESSIONS_KV` key `query_ask:disabled`: missing means on, present means off, and a read that throws refuses. `./per-ankh admin ask status|off|on` reads and writes that key and no other. A KV key rather than a var, because a var overridden with `wrangler secret put` reverts on the next deploy. A change reaches every location within about a minute. The catalog carries no on/off flag: it is edge-cached for 300s, so the page learns the state from a refused submit.
- **Cache.** A question asked again on the same day is answered from `SESSIONS_KV` (`cloud/src/query/ask-cache.ts`), with no model call. The key is a hash of the first request the question would send: model, prompt, tool, effort, temperature, today's date, and the question with case and whitespace folded. A deploy that changes any of them, or the date changing, makes a new key. Entries expire after a day. A selection is stored, and so is an `unsupported` reply to the first call. A failure and an `unsupported` reply after a retry are not, because both can follow a name that matched nobody, and that player can upload a game later. The cache is read after the off switch and before the limits, so a hit is not charged and a spent limit does not refuse it.
- **Limits.** Three of its own, all counted over the `ask` rows of the `ai_usage` table (`cloud/src/query/ask-usage.ts`), one row per question that reaches the model: questions per account in the last 24 hours (`PER_USER_QUERY_ASKS_PER_DAY`), and questions per IP and in total in the last hour (`PER_IP_QUERY_ASKS_PER_HOUR`, `GLOBAL_QUERY_ASKS_PER_HOUR`). Then the month's AI budget (`AI_MONTHLY_BUDGET_USD`, `cloud/src/ai-usage.ts`), which is one pool shared with the screenshot and guide classifiers and the momentum summary, and Explore ask's daily ceiling (`ASK_DAILY_BUDGET_CENTS`), which sums questions only. Only these two bound total spend, and classifier and momentum summary spend counts against the monthly budget. A question is reserved before its first call at its worst case, two calls at the output cap with nothing cached, and settled after its last with the token counts the replies reported, priced at `ASK_PRICES` (`cloud/src/query/ask.ts`). A question in flight, or one whose call threw, keeps its reservation, so the budget can over-count and never under-counts. A retry is part of its question, and an unsupported reply counts like a success. None of the limits is shared with `ad_hoc_query_view`, so a spent one stops the question input and leaves the builder working. `cloud/wrangler.toml` derives the numbers from the eval's cost per call. `./per-ankh admin ask status` shows the month's AI spend by feature and Explore ask's spend today.
- **Model.** Set in `cloud/src/query/ask.ts` (`ASK_MODEL`, `ASK_REASONING_EFFORT`, `ASK_TEMPERATURE`) by the eval, `npm run eval:ask`, which runs the test set in `scripts/eval-query-ask-questions.ts` through the same prompt, tool and checks. The request sends `store: false`, `tool_choice: "required"`, `temperature: 0`, a cap on output tokens, and an `x-session-affinity` header so requests share the prompt-prefix cache.
- **Notes:** The access-log line carries the question text (`ask_question`), unlike `GET /v1/query`'s shape-only line, so that real questions can feed the test set. It can carry a player's name. It also carries whether the answer cache hit (`ask_cache`: `hit` or `miss`), the outcome (`ask_outcome`), and on success the selection's shape under the same `query_*` fields `GET /v1/query` writes. A miss that reaches the model adds the call count and the token counts (`ask_attempts`, `ask_input_tokens`, `ask_cached_input_tokens`, `ask_output_tokens`). Not shared-cacheable: a `POST`.

---

## Account

### `GET /v1/users/me/online-ids`
List the caller's captured multiplayer online ids.

- **Auth:** Session.
- **Response 200:** `{ online_ids: string[] }`.
- **Errors:** `401 UNAUTHORIZED`.

### `DELETE /v1/users/me/online-ids/:id`
Forget one online id.

- **Auth:** Session.
- **Path:** `id` — the URL-encoded `online_id` value (no format constraint).
- **Response:** `204 No Content` (idempotent).
- **Errors:** `401 UNAUTHORIZED`.
- **Notes:** Scoped to the caller's own row; re-uploading a save re-links the id.

### `POST /v1/users/me/slug`
Set the caller's profile URL (`/u/<slug>`) — claiming one, or renaming the one they have.

- **Auth:** Session.
- **Body:** JSON `{ slug: string }`. Trimmed and lowercased before validation, so mixed-case input claims the lowercase name; must then match `^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$` (3–30 chars) and not be reserved (`admin`, `staff`, `moderator`, `support`, `me`, `per-ankh`, `perankh` — impersonation/brand holds, not route safety).
- **Response 200:** `{ slug }` — the normalized value as stored. Submitting the slug the caller already holds is a no-op success and does not start a cooldown.
- **Errors:** `401 UNAUTHORIZED`, `400 INVALID_SLUG` (bad format **or** reserved; the message states the rule and is safe to show verbatim), `409 SLUG_TAKEN` (another user holds it), `429 RATE_LIMIT_SLUG_RENAME` (inside the 7-day rename cooldown; the message names the time left), `429 RATE_LIMIT_SLUG_CLAIM` (15/hr per user), `415 UNSUPPORTED_MEDIA_TYPE`, `400 INVALID_BODY`.
- **Notes:** Most callers already hold a slug — one is derived from the display name at first login (see [Profile slugs](#profile-slugs)) — so this endpoint is mostly the correction of a derived name plus renames afterwards. Uniqueness is enforced by the `users.slug` unique index rather than a pre-check, so two simultaneous claims of the same name can't both win. How often the column can *change* is bounded by a **7-day cooldown** on `users.slug_changed_at`, as a predicate in the same conditional UPDATE (the successor to 0039's set-once `slug IS NULL`, and race-safe for the same reason); how often the endpoint can be *called* is bounded separately, since every well-formed request is a real D1 write and a name-availability probe, by the `slug_claim_attempt` bucket (24h retention, metadata-free, shared with the DELETE below). `slug_changed_at` records the user's **own** changes only: a derived or operator-set slug leaves it NULL, so a user's first correction is immediate. A change writes a `slug_claim` audit event with `{ slug, previous_slug }` (awaited; 90-day retention).

### `DELETE /v1/users/me/slug`
Release the caller's profile URL, leaving them on the `/users/<user_id>` permalink.

- **Auth:** Session.
- **Response:** `204 No Content` (idempotent).
- **Errors:** `401 UNAUTHORIZED`, `429 RATE_LIMIT_SLUG_CLAIM` (the same 15/hr attempts bucket as the POST).
- **Notes:** Deliberately **not** gated by the rename cooldown — taking your name back out of a public URL always works — but it does *stamp* it, so release-then-claim isn't a way around the gate. The released name returns to the pool immediately and anyone may claim it, so an old `/u/<name>` link can end up resolving to a different person; `/users/<user_id>` is the permalink that doesn't move. Writes a `slug_release` audit event with `{ previous_slug }` (awaited; 90-day retention) only when a slug was actually held.

### `POST /v1/users/me/terms`
Accept the current rules text for screenshots and guides. `POST /v1/games/:id/screenshots`, `POST /v1/guides/:id/images` and `POST /v1/guides/:id/publish` refuse with `403 TERMS_NOT_ACCEPTED` until it is done.

- **Auth:** Session.
- **Body:** JSON `{ accepted: true }` — the affirmative is in the body rather than implied by the route, because what this records is that a person agreed to something.
- **Response 200:** `{ terms_accepted_at }`, an ISO instant.
- **Errors:** `401 UNAUTHORIZED`, `415 UNSUPPORTED_MEDIA_TYPE`, `400 INVALID_BODY` (including `accepted: false`), `404 NOT_FOUND` (no `users` row behind a live session).
- **Notes:** `users.terms_accepted_at` is when the account last accepted the rules. An acceptance older than `TERMS_EFFECTIVE_AT` (`src/lib/terms/effective.ts`) is an agreement to an earlier text, so the three gates refuse it and this endpoint replaces it with now. An acceptance that already covers the current text is kept, so a second POST is idempotent and returns the original timestamp: a re-POST is not a second agreement. A rules edit and a new `TERMS_EFFECTIVE_AT` ship in the same deploy. Not a field on `POST /v1/auth/settings`, which is for reversible preferences. There is no endpoint to revoke it; removing the content is the reversible act.

### `GET /v1/users/me/guides`
The signed-in author's guides, drafts and published, most recently edited first.

- **Auth:** Session.
- **Response 200:** `{ guides: [{ guide_id, slug, title, rev, updated_at, published: { title, published_at, first_published_at } | null, has_unpublished_changes, excerpt }] }` — `title` and `rev` are the working copy's; `published` is null for a draft. `excerpt` is the card's, as on [`GET /v1/guides`](#get-v1guides): the published copy's for a published guide, the working copy's for a draft.
- **Errors:** `401 UNAUTHORIZED`.
- **Notes:** A taken-down guide is not listed: a takedown is not returned to its author. Uncapped; the drafts cap and the publish caps bound it.

_(Account settings live at [`POST /v1/auth/settings`](#post-v1authsettings).)_

---

## Tournaments — reads

All reads in this section are **Public (owner extras)** unless noted: a session is optional and only unlocks admin/owner fields; anonymous callers see the public shape. Setup-phase tournaments return a `404`-shape to non-admins (unless signups are open). All are per-IP rate-limited via the `tournament_view` bucket (2400 reads/hr; `429 RATE_LIMIT_TOURNAMENT_VIEW`) **except the list**, which has its own — see below.

The identifier segment on these reads accepts **either** the 21-char tournament id or the URL slug — the page read, detail, standings, bracket, stats, stats/games, stats/records, rounds, matches, match detail and video-archive alike. (The headings keep whichever spelling the route key carries, `:id` or `:slug`, because that key is what the access log and traces group on.) A caller holding a slug therefore asks for a tournament and its sub-resources in one round of requests instead of resolving the slug first; it costs no extra query, because each of these reads loads the tournament row regardless. Charging is unchanged: one `tournament_view` slot per read, whichever form the identifier took. The exceptions are `/export` and `/admins`, which take the id alone, and every tournament **mutation**.

### `GET /v1/tournaments`
List tournaments.

- **Query:** `status` (`setup`|`swiss`|`championship`|`complete`), `limit` (default 20, 1–100), `offset` (default 0).
- **Response 200:** `{ tournaments: [{ tournament_id, slug, name, status, signups_open, created_at, updated_at, swiss_wins_to_advance, swiss_losses_to_eliminate, swiss_max_rounds, map_pool_size, player_count, active_round: { round_number, matches_total, matches_reported } | null, champion: { display_name, avatar_url } | null }], limit, offset }`.
- **Errors:** `429 RATE_LIMIT_TOURNAMENT_LIST`.
- **Notes:** `active_round` in Swiss is the highest-numbered round, across both divisions. In the championship it is the lowest round not yet fully decided, and `matches_total` is the number of matches that round will hold, because a later round's matches are created one pair at a time. Setup-phase rows appear only to their admins or when `signups_open`. `tournament_list_view` bucket (600/hr per IP), **not** the `tournament_view` one the rest of this section draws on: the home page fetches this list on every render, so a shared budget would let landing-page traffic close the tournament pages.

### `GET /v1/tournaments/:id/page`
Everything a tournament page loads, in one read: the detail, the standings, the bracket and the match list. The tournament layout (`/tournaments/[slug]`), the home page's Featured Tournament panel and the upload page's tournament mode make this read.

- **Response 200:** `{ tournament: <GET /v1/tournaments/:slug body>, standings: <GET /v1/tournaments/:id/standings body>, bracket: <GET /v1/tournaments/:id/bracket body>, matches: <GET /v1/tournaments/:id/matches body's matches, unfiltered> }`. Each part is what its own endpoint returns to the same viewer, admin-only fields included.
- **Errors:** `404 TOURNAMENT_NOT_FOUND` (missing, or setup-phase to a non-admin), `429 RATE_LIMIT_TOURNAMENT_VIEW`.
- **Notes:** One `tournament_view` slot per read. The session, the rate-limit count and the tournament row are resolved once, and the bracket and the match list are serialized from one load of the matches. No query parameter chooses parts, so every caller asks for the same URL.

### `GET /v1/tournaments/:slug`
Tournament detail.

- **Path:** the tournament id or its slug, like the reads below. The route key keeps the `:slug` spelling it has always had.
- **Response 200:** `{ tournament_id, slug, name, description, status, division_a_name, division_b_name, swiss_wins_to_advance, swiss_losses_to_eliminate, swiss_max_rounds, map_pool, links, slot_counts: { swiss, championship, swiss_by_division: { A, B } }, signups_open, signup_question, collect_timezone, youtube_playlist_url, has_predictions, viewer_slot: { slot_id, division, swiss_seed } | null, is_viewer_admin, is_viewer_creator, owner: { display_name, avatar_url } | null, admins: [...], starts_at, completed_at, created_at, updated_at }`.
- **Errors:** `404 TOURNAMENT_NOT_FOUND` (missing, or setup-phase to a non-admin), `429 RATE_LIMIT_TOURNAMENT_VIEW`.
- **Notes:** `viewer_slot`, `is_viewer_admin`, `is_viewer_creator` require a session (else null/false).

### `GET /v1/tournaments/:id/standings`
Swiss standings per division + combined qualifier ranking.

- **Response 200:** `{ tournament_id, divisions: { A: { name, standings: RankedStanding[] }, B: {...} }, combined_qualifier_ranking?: [...] }`. Per-row fields include `slot_id, rank, wins, losses, status, h2h, buchholz_cut1, opponents_buchholz, cumulative, division, display_name, user_id, slug, avatar_url, swiss_seed, withdrawn`; `combined_qualifier_ranking` rows also carry `auto_seed` (the bracket seed a transition without `override_ranks` would assign, null for non-qualifiers; a substitute is seeded on their own games and same-record seeds may swap to avoid a Swiss rematch before the semifinals, so it can differ from row order); admins additionally see `signup_answer`, `timezone`, `slot_timezone` and `discord_username` (null for public). `timezone` is the occupant's scheduling zone already resolved account-first — `users.timezone` via the slot's `user_id`, else the slot's own column — so a substituted seat reports the player now in it. `slot_timezone` is that second column unresolved, which is what the roster's Zone editor seeds from and writes; it differs from `timezone` exactly when the occupant's account zone is outranking it.
- **Errors:** `404 TOURNAMENT_NOT_FOUND`, `429 RATE_LIMIT_TOURNAMENT_VIEW`.

### `GET /v1/tournaments/:id/bracket`
Championship bracket.

- **Response 200:** `{ tournament_id, slots: [{ slot_id, championship_seed, display_name, user_id, slug, avatar_url, timezone, signup_answer }], rounds: [{ round_id, round_number, status, matches: [<serializeMatch> & { total_turns, match_index }] }] }` (championship-phase only).
- **Errors:** `404 TOURNAMENT_NOT_FOUND`, `429 RATE_LIMIT_TOURNAMENT_VIEW`.
- **Notes:** Admin-only `slot_*_discord_username` / `slot_*_discord_id` inside matches are null for public viewers, as are each slot's `timezone` and `signup_answer`. A championship slot copies neither the Swiss slot's `signup_answer` nor its `timezone`, so the read takes both from the Swiss slot it was seeded from (`source_slot_id`). `timezone` resolves as the occupant's account zone, then the championship slot's own column, then the Swiss slot's. `signup_answer` is the championship slot's own, then the Swiss slot's. A championship slot created before migration 0065 has no `source_slot_id` and resolves from its own row alone. A round after the first holds only the matches whose two feeders are decided, so it can hold some of its matches or none; `match_index` (1-based) is each match's place in its round.

### `GET /v1/tournaments/:id/stats`
Competition stats (standings + caster leaderboard + player picks).

- **Response 200:** `{ standings: <public standings shape>, caster_leaderboard: [...], player_picks: [...] }`.
- **Errors:** `404 TOURNAMENT_NOT_FOUND`, `429 RATE_LIMIT_TOURNAMENT_VIEW`.
- **Notes:** Always the public standings shape (admin-only fields null) regardless of viewer. Uncached.

### `GET /v1/tournaments/:id/stats/games`
Aggregate game/chart stats over the tournament's completed matches.

- **Response 200:** `ChartBundleCore` (same core fields as user stats, "humans" focal — every human player; no `save_dates` or the other user-only Overview fields, and no record boards — those are the endpoint below).
- **Errors:** `404 TOURNAMENT_NOT_FOUND`, `429 RATE_LIMIT_TOURNAMENT_VIEW`.
- **Notes:** KV-cached, keyed on `{ tournament_id, updated_at, parser_version }`.

### `GET /v1/tournaments/:id/stats/records`
The record boards over the same completed-match games — feeds the tournament stats page's "Records" tab, which fetches when it opens.

- **Response 200:** `RecordsBundle` — the shape the user and global records endpoints return, over the tournament's games.
- **Errors:** `404 TOURNAMENT_NOT_FOUND`, `429 RATE_LIMIT_TOURNAMENT_VIEW`.
- **Notes:** Same viewability preamble and the same `tournament_view` budget as `/stats/games`. KV-cached under that endpoint's key plus a `:records` segment, so a tournament mutation drifts both at once; a miss on either builds both from one pass over the games.

### `GET /v1/tournaments/:id/rounds`
Round structure.

- **Response 200:** `{ tournament_id, rounds: [{ round_id, tournament_id, phase, division: "A"|"B"|null, round_number, status, generated_at, started_at, completed_at }] }`.
- **Errors:** `404 TOURNAMENT_NOT_FOUND`, `429 RATE_LIMIT_TOURNAMENT_VIEW`.

### `GET /v1/tournaments/:id/matches`
Matches, with optional filters — the source for upcoming/scheduled games.

- **Query:** `round_id`, `phase`, `division`, `slot_id`, `status` (all optional, in-memory filters; an unknown value filters to nothing rather than erroring). `?status=pending` is the schedule read: what is still to come rather than an event's whole record.
- **Response 200:** `{ tournament_id, matches: [<serializeMatch> & { round_id, round_number, phase, division }] }`. Each match carries `status` (e.g. `pending`), `match_number`, both slots' display names/nations/avatars plus each occupant's `slot_a/b_user_id` and `slot_a/b_slug`, `map_script`, `winner_slot_id`/`game_id`/`reported_at`, and a `parts[]` array of scheduled sittings — each part `{ id, scheduled_at, casters[], streams }`, each caster `{ user_id, name, display_name, slug, avatar_url }`.
- **Errors:** `404 TOURNAMENT_NOT_FOUND`, `429 RATE_LIMIT_TOURNAMENT_VIEW`.
- **Notes:** "Upcoming" = `status: "pending"` and/or a future `parts[].scheduled_at`. Admin-only discord fields are null for public viewers.

### `GET /v1/tournaments/:id/matches/:match_id`
Single match detail.

- **Path:** `id`, `match_id` (both 21-char).
- **Response 200:** `{ ...serializeMatch, round_id, round_number, phase, division, tournament_id }`.
- **Errors:** `404 MATCH_NOT_FOUND` (missing, or the match's round isn't in this tournament), `404 TOURNAMENT_NOT_FOUND`, `429 RATE_LIMIT_TOURNAMENT_VIEW`.

### `GET /v1/tournaments/:id/video-archive`
The tournament's recorded games, grouped **match → part → angle** — the shape the Videos tab browses. A match is one game, played across one or more **parts** (its `parts[]` sittings), each of which may have been filmed from several **angles**: a caster's broadcast, or a player's own point of view.

Videos come from the admin-set playlist (`youtube_playlist_url`), KV-cached stale-while-revalidate like the profile videos read. With `YOUTUBE_API_KEY` configured the whole playlist is enumerated via the Data API (`playlistItems.list`, paged, capped at 500), and `videos.list` (`part=liveStreamingDetails,contentDetails`, one further unit per 50 videos) re-dates broadcasts to when they aired and supplies each runtime. Without the key the RSS fallback's recent entries are still attributed and listed, but none carries a runtime, so every part is priced at zero and dated by its VOD publish instant.

- **Response 200:** `{ source: "api" | "feed" | "none", matches: ArchiveMatch[], unattributed: Video[] }`. `source` says where the videos came from — the keyed Data API read, the keyless RSS fallback, or nothing because no playlist is configured — so a client can tell "no key" from "no footage" from "no playlist", which are otherwise the same empty list.
  - `ArchiveMatch` — `{ match_id, match_number, round_number, phase, division, status, slot_a_id, slot_b_id, slot_a_display_name, slot_b_display_name, slot_a_nation, slot_b_nation, winner_slot_id, map_script, total_turns, parts, gaps }`. Occupants are resolved the way every match surface resolves them: the report-time snapshot for a decided match so a substitution never rewrites who played, the live slot for a pending one. Nations come from the linked game's player summaries, so a crest here matches the one `GET /v1/tournaments/:id/matches` draws. `gaps` counts scheduled sittings with no surviving footage — when it is non-zero the time below is a **floor**, not a total.
  - `parts[]` — `{ n, aired, seconds, angles }`, in the order they aired. `seconds` is the **union** of every angle's broadcast window, so several cameras on the same hours collapse to those hours while cameras that relayed one long session between them add up.
  - `angles[]` — `{ video, channel, angle: "cast"|"pov", seconds: number|null, aired }`. `video` carries the same three-way uploader attribution as the cross-tournament feed. `angle` is answered from the record where the record knows: an uploader who is one of the two players is a `pov`, one on record in `parts[].casters[]` is a `cast`, and only an uploader who is neither is classified from the title and channel name. `seconds` is null for a broadcast still running and on the keyless path; such an angle is listed but adds nothing to its part's time.
  - `unattributed` — playlist videos no match claimed, returned rather than dropped so the gaps stay visible.
- **Errors:** `404 TOURNAMENT_NOT_FOUND`, `429 RATE_LIMIT_TOURNAMENT_VIEW`.
- **Notes:** Matches sort by `match_number`. Byes are excluded, and a pending match nobody filmed is omitted; a **decided** match (complete or forfeit) with no footage is kept, because that is a gap in the archive rather than a match that never happened. Attribution is computed per request, over the KV-cached playlist; only the playlist fetch is cached. A stored `parts[].streams[]` link naming a video wins outright; otherwise the title is matched against the tournament's own roster — the two names around a "vs" when the title has one, else the one pairing its names fit, and nothing when they fit more than one. The match *number* printed in titles is deliberately not used — see `cloud/src/tournament/video-archive.ts` for why.

---

## Tournaments — lifecycle & configuration

### `POST /v1/tournaments`
Create a tournament.

- **Auth:** Session + **Beta**. Non-beta → `403 TOURNAMENT_CREATE_FORBIDDEN`.
- **Body:** `CreateTournamentSchema` — `name` (required, 1–120); optional `slug` (slug regex), `description` (≤2000), `division_a_name`/`division_b_name` (1–64), `swiss_wins_to_advance`/`swiss_losses_to_eliminate`/`swiss_max_rounds` (int 1–20), `map_pool` (`MapPoolSchema`: ≤64 entries of `{ id?, script, options? }`).
- **Response 201:** `{ tournament: { tournament_id, slug, name, description, status: "setup", division_a_name, division_b_name, swiss_wins_to_advance, swiss_losses_to_eliminate, swiss_max_rounds, map_pool, slot_counts: { swiss: 0, championship: 0 }, is_viewer_admin: true, created_at, updated_at } }`.
- **Errors:** `403 TOURNAMENT_CREATE_FORBIDDEN`, `429 RATE_LIMIT_TOURNAMENT_CREATE` (5/hr), `400 SLUG_RESERVED`, `409 SLUG_TAKEN`, `400 MAP_OPTIONS_INVALID`, `400 INVALID_THRESHOLDS`, `500` (`SLUG_DERIVATION_FAILED`, `TOURNAMENT_LOAD_FAILED`).
- **Notes:** The creator is added to `tournament_admins` in the same batch. Thresholds default to 5/3/3.

### `PATCH /v1/tournaments/:id`
Edit tournament configuration.

- **Auth:** Tournament admin.
- **Path:** `id` (21-char).
- **Body:** `PatchTournamentSchema` (all optional) — `name`, `description`, `division_a_name`/`division_b_name`, `swiss_wins_to_advance`/`swiss_losses_to_eliminate`/`swiss_max_rounds`, `map_pool`, `links` (`LinksSchema`: ≤16 of `{ label, url }`), `signups_open` (boolean), `starts_at` (nullable ISO-8601), `signup_question` (nullable, ≤2000), `collect_timezone` (boolean — whether the signup form asks for an IANA zone), `youtube_playlist_url` (nullable YouTube playlist URL, ≤500 — validated to a youtube.com host + list id).
- **Response 200:** `{ tournament }` (the full row).
- **Errors:** `409 TOURNAMENT_LOCKED` (swiss-config edit when status ≠ setup), `409 INVALID_PHASE` (`signups_open` while locked), `400 INVALID_THRESHOLDS`, `400 MAP_OPTIONS_INVALID`, `409 TOURNAMENT_COMPLETE` / `409 MAP_POOL_LOCKED` (map-pool edits), `500 MAP_CONFIG_INVALID`, plus auth/body codes.
- **Notes:** Swiss config freezes once status ≠ setup. The map pool is append-only after setup (existing entries frozen; new ones may be added) and fully frozen when complete. `links` / `starts_at` / `signup_question` / `collect_timezone` / `youtube_playlist_url` are never phase-locked.

### `DELETE /v1/tournaments/:id`
Cancel (delete) a tournament.

- **Auth:** **Tournament creator** or site admin (co-admins excluded).
- **Path:** `id` (21-char).
- **Response 200:** `{ deleted: true }`.
- **Errors:** `401 UNAUTHORIZED`, `404 TOURNAMENT_NOT_FOUND`, `403 FORBIDDEN_DELETE`, `409 CANNOT_DELETE_COMPLETED`.
- **Notes:** Completed tournaments are deletable only via the CLI. Slots/rounds/matches/admins cascade; game blobs are left intact.

### `POST /v1/tournaments/:id/start`
Start the tournament (setup → swiss).

- **Auth:** Tournament admin.
- **Path:** `id` (21-char).
- **Response 201:** `{ tournament, rounds: [{ division, round_id, matches }] }`.
- **Errors:** `409 INVALID_PHASE` (status ≠ setup), `409 NO_SLOTS`, `409 DIVISION_EMPTY`, `409 MAP_CONFIG_EMPTY`, `500 MAP_CONFIG_INVALID`, plus auth codes.
- **Notes:** One-shot; generates Round 1 for both divisions and clears `signups_open`.

### `POST /v1/tournaments/:id/transition-championship`
Advance swiss → championship.

- **Auth:** Tournament admin.
- **Path:** `id` (21-char).
- **Body:** `TransitionChampionshipSchema` — `{ override_ranks?: string[] }` (slot ids; bypasses auto-promotion).
- **Response 201:** `{ status: "championship", round_id, matches, qualifier_count, bracket_size, byes, seed_order: string[] }`.
- **Errors:** `409 INVALID_PHASE` (status ≠ swiss), `409` (pending swiss matches block, via auto-close), `400 INVALID_OVERRIDE` / `OVERRIDE_SLOT_NOT_IN_TOURNAMENT` / `OVERRIDE_SLOT_WRONG_PHASE`, `409 INSUFFICIENT_QUALIFIERS` (body includes `qualifier_count`, `ranked[]`), `500` (`SOURCE_SLOT_MISSING`, `MAP_CONFIG_INVALID`), plus auth/body codes.
- **Notes:** Auto-ranks non-withdrawn qualifiers (losses → H2H → Buchholz cut-1 → opponents' Buchholz → cumulative → swiss seed) unless `override_ranks` is given. A substitute is then seeded on their own games, and same-record seeds may swap to avoid a Swiss rematch before the semifinals (both in `autoChampionshipSeedOrder`), so the seed order is the standings response's `auto_seed`, which can differ from row order. Generates championship round 1 (with byes for non-power-of-2 fields), and the round-2 match of any two adjacent byes.

---

## Tournaments — slots

All **Tournament admin**, all take `id` (and `slot_id`) as 21-char nanoids, all share the `tournament_admin` rate-limit bucket (30/hr; `429 RATE_LIMIT_TOURNAMENT_ADMIN`).

### `POST /v1/tournaments/:id/slots`
Bulk-create slots.

- **Body:** `BulkCreateSlotsSchema` — array (1–200) of `{ division: "A"|"B", discord_username (1–64, lowercased), swiss_seed?: int (1–1000), user_id?: 21-char }`.
- **Response 201:** `{ created: [{ slot_id, division, swiss_seed }] }`.
- **Errors:** `409 INVALID_PHASE` (status ≠ setup), `400 INVALID_USER_ID`, `409 DUPLICATE_USERNAME` (collision with an existing swiss slot), `400 DUPLICATE_USERNAME` (dup within the batch).
- **Notes:** A supplied `user_id` pre-links the slot (canonical username/id resolved from `users`, so it's claimed from the start). Free-text slots claim at OAuth login. Missing `swiss_seed` auto-assigns the next per division.

### `POST /v1/tournaments/:id/slots/reorder`
Renumber swiss seeds / reassign divisions.

- **Body:** `ReorderSlotsSchema` — `{ divisions: { A: string[], B: string[] } }` (slot ids, ≤200 each).
- **Response 200:** `{ slots: SlotRef[] }`.
- **Errors:** `409 INVALID_PHASE` (status ≠ setup), `400 DUPLICATE_SLOT`, `400 INCOMPLETE_REORDER` (must list every swiss slot exactly once).

### `POST /v1/tournaments/:id/slots/swap`
Swap the occupants of two same-phase slots (identity moves; the seat — seed, division, match history — stays). Re-pairs the people in every pending match the seats are in, e.g. to unblock a round-1 match when one player is unavailable.

- **Body:** `SwapSlotsSchema` — `{ slot_a_id, slot_b_id }`.
- **Response 200:** `{ slots: [SlotRow, SlotRow] }` (the two updated slots).
- **Errors:** `400 SAME_SLOT`, `404 SLOT_NOT_FOUND`, `409 PHASE_MISMATCH`, `409 SLOT_WITHDRAWN`, `409 TOURNAMENT_LOCKED` (cross-division after start), `409 SLOT_HAS_RESULTS` (either seat has a decided match — incl. a bye — so results can never be reattributed).

### `PATCH /v1/tournaments/:id/slots/:slot_id`
Edit a slot.

- **Body:** `PatchSlotSchema` (all optional) — `discord_username` (1–64, lowercased), `division` (`A`|`B`), `swiss_seed` (int 1–1000), `user_id` (21-char), `signup_answer` (nullable, ≤2000), `timezone` (nullable IANA zone id, validated against `Intl` and stored canonicalized).
- **Response 200:** `{ slot }` (the full row).
- **Errors:** `404 SLOT_NOT_FOUND`, `409 TOURNAMENT_LOCKED` (division change when status ≠ setup), `400 INVALID_USER_ID`, `409 DUPLICATE_USERNAME`.
- **Notes:** A `user_id` pre-links identity; a free-text occupant change clears the link (re-claim at login). Only the division change is phase-gated. `timezone` deliberately is not: the signup picker needs `status=setup` **and** `signups_open`, so from `swiss` onward this is the only writer of a seat's zone — it is how an admin fills in zones for a tournament already under way. An occupant's account zone still outranks what is written here (see `slotTimezone`).

### `DELETE /v1/tournaments/:id/slots/:slot_id`
Remove a slot (setup only).

- **Response:** `204 No Content`.
- **Errors:** `409 INVALID_PHASE` (status ≠ setup — use withdraw after start), `404 SLOT_NOT_FOUND`.

### `POST /v1/tournaments/:id/slots/:slot_id/withdraw`
Withdraw a slot (swiss/championship).

- **Response 200:** `{ slot }` (idempotent — returns the current row if already withdrawn).
- **Errors:** `409 INVALID_PHASE` (not swiss/championship), `404 SLOT_NOT_FOUND`.
- **Notes:** Forfeits the slot's pending match(es) to the opponent and may advance the round. Admin-only (players can't self-withdraw post-start).

### `DELETE /v1/tournaments/:id/slots/:slot_id/withdraw`
Reinstate a withdrawn slot.

- **Response 200:** `{ slot }` (idempotent). No phase gate.
- **Errors:** `404 SLOT_NOT_FOUND`.
- **Notes:** Takes effect from the next round generated; a prior auto-forfeit is not undone.

---

## Tournaments — matches

### `POST /v1/tournaments/:id/rounds/:round_id/matches`
Add a match to an open Swiss round (late pairing) — the catch-up game for a substitute reinstated after the round was paired.

- **Auth:** Tournament admin.
- **Body:** `{ slot_a_id, slot_b_id }`.
- **Response 201:** `{ match }` — pending, map auto-assigned by the round-generation engine (fresh-map rule, then a script the round's other matches don't use), next `match_index`/`match_number`, pick order to `slot_b`. The round won't auto-close until this match is reported; there is no un-add.
- **Errors:** `404 ROUND_NOT_FOUND`/`SLOT_NOT_FOUND`, `400 SAME_SLOT`, `409 TOURNAMENT_LOCKED` (not swiss) / `ROUND_CLOSED` / `WRONG_DIVISION` / `SLOT_WITHDRAWN` / `SLOT_INACTIVE` (already advanced or eliminated) / `ALREADY_PAIRED`.

### `PATCH /v1/tournaments/:id/matches/:match_id`
Retroactively edit a match result.

- **Auth:** Tournament admin.
- **Path:** `id`, `match_id` (21-char).
- **Body:** `PatchMatchSchema` (all optional) — `winner_slot_id` (nullable 21-char), `status` (`pending`|`complete`|`forfeit`|`bye`), `game_id` (nullable 21-char), `notes` (≤2000).
- **Response 200:** `{ match }` (the full row).
- **Errors:** `404 MATCH_NOT_FOUND`, `409 DOWNSTREAM_BLOCKED` (swiss: a later round of the division already has reported matches, or the championship has started; championship: the edit would change who sits in the match this one feeds, and that match is reported), `400` (`WINNER_NOT_IN_MATCH`, `SLOT_NOT_IN_TOURNAMENT`, `WINNER_REQUIRES_NON_PENDING_STATUS`, `WINNER_REQUIRED_FOR_STATUS`), plus auth/body codes.
- **Notes:** Enforces the status↔winner invariant. In Swiss, a forward transition may auto-generate the next round. In the championship, an edit that would change who sits in the pending match this one feeds deletes that match, and every edit may create the matches whose feeders are now decided, close a round, or complete the tournament.

### `PATCH /v1/tournaments/:id/matches/:match_id/map`
Reassign a pending match's map.

- **Auth:** Tournament admin.
- **Path:** `id`, `match_id` (21-char).
- **Body:** `PatchMatchMapSchema` — `{ map_pool_id?: string }` (must be in the tournament's pool).
- **Response 200:** `{ match }`.
- **Errors:** `404 MATCH_NOT_FOUND`, `409 MATCH_NOT_PENDING` (also when the match is reported while the edit runs), `500 MAP_CONFIG_INVALID`, `400 MAP_NOT_IN_POOL`.
- **Notes:** Only pending/bye matches; denormalizes `map_script` onto the match. Slot identity is not patchable here.

### `POST /v1/tournaments/:id/matches/:match_id/map/redraw`
Draw another map for a pending match, by the same rules as round generation.

- **Auth:** Tournament admin.
- **Path:** `id`, `match_id` (21-char).
- **Body:** none.
- **Response 200:** `{ match }`.
- **Errors:** `404 MATCH_NOT_FOUND`, `409 MATCH_NOT_PENDING` (also for a bye, for a pending match with no opponent, and when the match is reported while the redraw runs), `409 NO_ALTERNATIVE_MAP` (the pool has no script other than the current one), `500 MAP_CONFIG_INVALID`.
- **Notes:** Runs the round-generation engine (`assignMap`) over the pool minus the match's current script, so the script always changes. It prefers a script neither player has played in the tournament (a championship match counts each seat's Swiss maps) and one not already used in the same round. The pick among those scripts is random, not seeded as a match's first draw is. Once every other script has been played by one of the two players, the pick follows the deterministic forced-repeat order (fewest combined plays first).

### `PATCH /v1/tournaments/:id/matches/:match_id/schedule`
Set a match's scheduled sittings (times, casters, streams).

- **Auth:** Tournament admin **or** match participant (either slot's owner). Anonymous → `401`.
- **Path:** `id`, `match_id` (21-char).
- **Body:** `PatchMatchPartsSchema` — `parts` (≤30) of `{ id?, scheduled_at (nullable ISO-8601), casters (≤10) of { user_id?, name? }, streams (≤20) of { url (YouTube/Twitch allowlist), label? } }`; `expected_rev?` (int, for CAS).
- **Response 200:** `{ match: { ...row, parts } }`.
- **Errors:** `401 UNAUTHORIZED`, `404 MATCH_NOT_FOUND`, `403 NOT_MATCH_PARTICIPANT`, `429 RATE_LIMIT_TOURNAMENT_SCHEDULE` (60/hr), `409 MATCH_NOT_PENDING` (bye), `403 NOT_TOURNAMENT_ADMIN` (participant editing a decided match), `400 INVALID_USER_ID`, `409 CONFLICT` (`parts_rev` CAS mismatch, or the match's prediction lock changed since the read), plus body codes.
- **Notes:** Replace-all over the parts list, guarded by a `parts_rev` CAS (last-write-wins when `expected_rev` is omitted). The write also sets the match's prediction lock (`lockAfterScheduleEdit`). It is conditioned on the lock it read as well, because a revert to pending moves the lock without bumping `parts_rev`. Linked casters snapshot their canonical username. Decided matches are editable admin-only (participants blocked to prevent stream-wipe by the loser).

### `POST /v1/tournaments/:id/matches/:match_id/parts/:part_id/casters/me`
Add yourself as a caster on a match part.

- **Auth:** Session (any logged-in user who isn't a participant in the match).
- **Path:** `id`, `match_id` (21-char), `part_id` (1–40 chars).
- **Body:** `CastMatchPartSchema` — `{ role?: "streamer" | "cocaster", stream_url?: string }` (role defaults: streamer if the part has no caster, else co-caster). `stream_url` (YouTube/Twitch allowlist) is saved to the account (`users.stream_url`) before the cast applies — the one-time "remember my stream" path.
- **Response:** `204 No Content` (refetch to see the result).
- **Errors:** `400 INVALID_BODY`, `401 UNAUTHORIZED`, `403 PARTICIPANT_CANNOT_CAST`, `404 MATCH_NOT_FOUND` / `PART_NOT_FOUND`, `409 MATCH_NOT_PENDING` / `TOO_MANY_CASTERS` / `CONFLICT`, `429 RATE_LIMIT_TOURNAMENT_SCHEDULE`.
- **Notes:** Self-only (keyed by your `user_id`); the caster name is snapshotted from your Discord username. Casting is third-party: either slot's occupant is refused with `403 PARTICIPANT_CANNOT_CAST` (distinct from `NOT_MATCH_PARTICIPANT`, which means the inverse). Taking the streamer slot auto-attaches your stored stream link to the part's streams (skipped for co-casters, already-listed URLs, and at the 20-stream cap). CAS on `parts_rev`; max 10 casters/part. Shares the `tournament_schedule` budget.

### `DELETE /v1/tournaments/:id/matches/:match_id/parts/:part_id/casters/me`
Remove yourself as a caster.

- **Auth:** Session.
- **Path:** `id`, `match_id` (21-char), `part_id` (1–40 chars).
- **Response:** `204 No Content`.
- **Errors:** `401 UNAUTHORIZED`, `403 PARTICIPANT_CANNOT_CAST`, `404 MATCH_NOT_FOUND` / `PART_NOT_FOUND`, `409 MATCH_NOT_PENDING` (bye) / `CONFLICT`, `429 RATE_LIMIT_TOURNAMENT_SCHEDULE`.
- **Notes:** Self-only. Allowed even on decided matches (byes still rejected). Casting is third-party in both directions, so either slot's occupant is refused here too — a player never has a caster entry on their own match to remove. Also removes your stored stream link (matched by URL) from the part's streams, undoing the cast auto-attach.

---

## Tournaments — admins

### `GET /v1/tournaments/:id/admins`
List a tournament's admins.

- **Auth:** Tournament admin (the read still requires admin and consumes the admin rate-limit budget).
- **Path:** `id` (21-char).
- **Response 200:** `{ admins: [{ user_id, display_name, slug: string|null, avatar_url, is_creator: boolean }] }` (ordered by grant time).
- **Errors:** `401 UNAUTHORIZED`, `403 NOT_TOURNAMENT_ADMIN`, `429 RATE_LIMIT_TOURNAMENT_ADMIN`, `404 TOURNAMENT_NOT_FOUND`.
- **Notes:** The only tournament endpoint that exposes admin `user_id`s (public detail hides them).

### `POST /v1/tournaments/:id/admins`
Grant co-admin.

- **Auth:** Tournament admin.
- **Path:** `id` (21-char).
- **Body:** `GrantAdminSchema` — `{ user_id: string }` (21-char).
- **Response 201:** `{ admin: { user_id, display_name, slug, avatar_url, is_creator } }` — the same shape the list endpoint returns.
- **Errors:** `404 USER_NOT_FOUND`, plus auth/body codes.
- **Notes:** Idempotent (`INSERT OR IGNORE`). A granted admin can act regardless of beta status.

### `DELETE /v1/tournaments/:id/admins/:user_id`
Revoke co-admin.

- **Auth:** Tournament admin.
- **Path:** `id`, `user_id` (21-char).
- **Response 200:** `{ revoked: true }`.
- **Errors:** `409 CANNOT_REMOVE_CREATOR`, `404 ADMIN_NOT_FOUND`, plus auth codes.

---

## Tournaments — player self-service

All **Session** (anonymous → `401 UNAUTHORIZED`). `me` = the session user.

### `POST /v1/tournaments/:id/signup`
Sign yourself up.

- **Path:** `id` (21-char).
- **Body:** `TournamentSignupSchema` — `{ division: "A"|"B", signup_answer?: string (≤2000), timezone?: string (IANA zone id) }`. `timezone` is stored only when the tournament has `collect_timezone` set — the switch is the gate, not the form — and is otherwise dropped.
- **Response 201:** `{ slot: { slot_id, division, swiss_seed } }`.
- **Errors:** `409 SIGNUPS_CLOSED` (status ≠ setup or signups closed), `409 ALREADY_SIGNED_UP`, `404 TOURNAMENT_NOT_FOUND`, `404 USER_NOT_FOUND` (the session's account has no `users` row), plus body codes.
- **Notes:** Identity comes from the session, not the body. One slot per user (race-guarded).

### `DELETE /v1/tournaments/:id/signup`
Withdraw your own signup (before start).

- **Path:** `id` (21-char).
- **Response:** `204 No Content`.
- **Errors:** `409 TOURNAMENT_STARTED` (status ≠ setup), `404 NOT_SIGNED_UP`, `404 TOURNAMENT_NOT_FOUND`.
- **Notes:** Allowed even when signups are closed, as long as the tournament hasn't started. Post-start, an admin must withdraw the slot.

### `GET /v1/users/me/tournaments`
Tournaments you have a slot in.

- **Response 200:** `{ tournaments: [{ tournament_id, slug, name, status, slot_id, division, claim_banner_dismissed_at }] }`.
- **Errors:** `401 UNAUTHORIZED`.

### `GET /v1/users/me/admin-tournaments`
Tournaments you administer.

- **Response 200:** `{ tournaments: [{ tournament_id, slug, name, status }] }`.
- **Errors:** `401 UNAUTHORIZED`.

### `GET /v1/users/me/opponents`
Your twelve suggested opponents — players you should get a close game against.

- **Auth:** Session.
- **Response 200:** `{ opponents: [{ user_id, display_name, slug, avatar_url, discord_url, meetings, badges, map }], rated }`. `map` is `{ name, setting, url }` — a map from the community atlas' published pool whose script neither player has played in the last six months, resolved from the stored anchor at read time (`null` when there was no pool to pick from, or the atlas has since dropped that map). `name` and `setting` together identify the map unambiguously, which is what a pasted invitation needs: `name` carries the variant where the pool holds several of one script ("DOTA Jungle"), and `setting` is trimmed to the size and aspect ratio ("Duel · wide"), which is what separates two entries sharing a variant. `url` deep-links the atlas, which answers the rest of the configuration. `discord_url` is their Discord profile, built from the snowflake `avatar_url` already carries — no `discord_*` field is serialized, and the handle never is. `meetings` is how many rated games the pair has already played; `badges` is a subset of `active_this_week` / `new_here`; `rated` is whether the viewer has any rated multiplayer game at all, which is what separates "nothing yet" from "nothing this week".
- **Errors:** `401 UNAUTHORIZED`.
- **Notes:** There is no by-user-id form of this route, by design — a player sees only their own list. The response carries no rating, win probability or score, and neither does the table behind it (migration 0046); the model runs entirely inside the Worker. The list is rebuilt by the nightly cron and ordered by when each opponent was last active, so its order is not a ranking. An empty list is a normal answer.

### `POST /v1/users/me/tournaments/:id/dismiss-banner`
Dismiss the "claim your slot" banner.

- **Path:** `id` (21-char).
- **Response 200:** `{ dismissed: number }` (rows updated; `0` on a repeat call).
- **Errors:** `401 UNAUTHORIZED`, `404 NO_SLOT_IN_TOURNAMENT`.
- **Notes:** Idempotent; requires you to own a slot in the tournament.

---

## Tournaments — predictions

Championship predictions (`docs/tournament-predictions-design.md`, `cloud/src/tournament/predictions.ts`): any signed-in user picks the winner of each championship match before it locks, plus one champion. A correct match pick scores `16 >> (total_rounds − round_number)`, so the Final is worth 16 and each round before it half the next; a correct champion pick is worth 16. Nobody else's picks on a match are visible until it is decided. The writes take the 21-char tournament id, not the slug.

### `GET /v1/tournaments/:id/predictions`
Every championship match's pick count, the viewer's own picks, and the leaderboard.

- **Auth:** Public. Signed out, every `my_pick` is null, every `can_pick` false, and `champion.eligible_slot_ids` empty.
- **Response 200:** `{ total_rounds, round_points, champion_points, matches: PredictionMatch[], champion: { open, pick_count, split, my_pick, eligible_slot_ids }, leaderboard: PredictionLeaderboardRow[] }`. `round_points` is what a correct pick is worth in each round, round 1 first (`[1, 2, 4, 8, 16]` in a 32-seat bracket; empty before the championship has a round).
  - `PredictionMatch` — `{ match_id, round_number, points, locked, pick_count, split, my_pick: { slot_id, outcome: "open"|"locked"|"correct"|"wrong"|"void" } | null, can_pick }`. `split` (slot_id → picks) is null until the match is decided. `can_pick` is false once locked and for a player in the match.
  - `champion.split` is null until the tournament is complete; `champion.my_pick.outcome` is `"pending"|"correct"|"wrong"|"void"`.
  - `PredictionLeaderboardRow` — `{ user_id, rank, display_name, avatar_url, slug, points, correct, champion_correct }`, ranked by points, then a correct champion pick, then points from the later rounds. Rows still tied after all three share a `rank` (1, 1, 3).
- **Errors:** `404 TOURNAMENT_NOT_FOUND`, `429 RATE_LIMIT_TOURNAMENT_VIEW`.
- **Notes:** Ids only; clients name the players from the bracket read. Byes are omitted. A pick is `void` when a substitute changed either seat after it was made, or when the match was a forfeit; void picks score nothing and are left out of `pick_count` and `split`. Points are computed from current results on every read, so an admin edit or revert shows up with nothing to recompute. Uncached.

### `POST /v1/tournaments/:id/matches/:match_id/prediction`
Pick the winner of a championship match, or change the pick.

- **Auth:** Session (any logged-in user who isn't a participant in the match).
- **Path:** `id`, `match_id` (both 21-char).
- **Body:** `PredictionPickSchema` — `{ slot_id }`, one of the match's two slots.
- **Response:** `204 No Content` (refetch to see the result).
- **Errors:** `400 INVALID_BODY` / `SLOT_NOT_IN_MATCH`, `401 UNAUTHORIZED`, `403 PARTICIPANT_CANNOT_PREDICT`, `404 MATCH_NOT_FOUND`, `409 NOT_PREDICTABLE` (a Swiss match or a bye) / `PREDICTION_LOCKED`, `429 RATE_LIMIT_TOURNAMENT_PREDICTION`.
- **Notes:** A match locks at its earliest scheduled part's start, or when it is reported if it has none. The pick records who sits in each seat, which is what voids it after a substitution. The insert is conditioned on the match's status and lock as the handler read them, so a result or reschedule that lands mid-request answers `409 PREDICTION_LOCKED`.

### `DELETE /v1/tournaments/:id/matches/:match_id/prediction`
Clear your pick on a match.

- **Auth:** Session.
- **Path:** `id`, `match_id` (both 21-char).
- **Response:** `204 No Content`.
- **Errors:** `401 UNAUTHORIZED`, `403 PARTICIPANT_CANNOT_PREDICT`, `404 MATCH_NOT_FOUND`, `409 NOT_PREDICTABLE` / `PREDICTION_LOCKED`, `429 RATE_LIMIT_TOURNAMENT_PREDICTION`.
- **Notes:** The delete is conditioned on the match's status and lock as the handler read them, like the pick, so a result or reschedule that lands mid-request answers `409 PREDICTION_LOCKED`. Clearing when there is no pick answers 204.

### `POST /v1/tournaments/:id/predictions/champion`
Pick the tournament champion, or change the pick.

- **Auth:** Session (anyone, players included; a player may pick themselves).
- **Body:** `PredictionPickSchema` — `{ slot_id }`, a championship slot that is neither withdrawn nor knocked out.
- **Response:** `204 No Content`.
- **Errors:** `400 INVALID_BODY` / `SLOT_NOT_ELIGIBLE`, `401 UNAUTHORIZED`, `404 TOURNAMENT_NOT_FOUND`, `409 PREDICTION_LOCKED`, `429 RATE_LIMIT_TOURNAMENT_PREDICTION`.
- **Notes:** Open while the tournament is in `championship` and any first-round match is still unlocked; fixed after that. The insert is conditioned on the status and lock of the first-round match that locks last, as the handler read them, so a change to it mid-request answers `409 PREDICTION_LOCKED`.

### `DELETE /v1/tournaments/:id/predictions/champion`
Clear your champion pick while it is still open.

- **Auth:** Session.
- **Response:** `204 No Content`.
- **Errors:** `401 UNAUTHORIZED`, `404 TOURNAMENT_NOT_FOUND`, `409 PREDICTION_LOCKED`, `429 RATE_LIMIT_TOURNAMENT_PREDICTION`.
- **Notes:** The delete is conditioned the same way as the champion pick, on the first-round match that locks last. Clearing when there is no pick answers 204.

---

## Tournament export

### `GET /v1/tournaments/:id/export`
Download standings + matches as CSVs.

- **Auth:** Session + **Tournament admin** (unlike the other reads — anonymous → `401`, not a setup-gated `404`).
- **Path:** `id` (21-char).
- **Response 200:** `application/zip` (`standings.csv` + `matches.csv`), `Content-Disposition: attachment; filename="<slug>-export.zip"`; `Cache-Control: private, no-store`.
- **Errors:** `401 UNAUTHORIZED`, `403 NOT_TOURNAMENT_ADMIN`, `404 TOURNAMENT_NOT_FOUND`, `429 RATE_LIMIT_TOURNAMENT_EXPORT` (30/hr per user).
- **Notes:** Standings CSV uses the full admin shape. Not behind the per-IP view limit.

---

## Challenge maps — `/v1/challenges/*`

A **challenge map** is a turn-1 single-player save (one human, at most one AI) uploaded by its creator with a set of objectives; anyone downloads it, plays, and uploads the run through [`POST /v1/games`](#post-v1games) with `challenge_id`. The run is scored server-side against the stored rules (`src/lib/challenges/scoring.ts`, shared with the client's preview); the score is the turn every objective is met, lower is better. Challenges are addressed by their public `number` (starting at 27, continuing the Discord series) — the 21-char `challenge_id` only travels in the upload form. Design: `docs/challenge-maps-design.md`.

Reads are **Public** and per-IP rate-limited via `challenge_view` (600/hr; `429 RATE_LIMIT_CHALLENGE_VIEW`; scraper UAs exempt). A session only unlocks the `viewer` block. Challenge shape — `{ challenge_id, number, title, description, status: "open" | "closed", closes_at, created_at, updated_at, creator: { user_id, display_name, avatar_url, slug }, setup, objectives, criteria, map_size_bytes, submission_count, runner_count }`, where `setup` is the `ChallengeSetup` extracted from the map (seat, nation, leader, starting traits, AI count, enabled wonders, map metadata) and `objectives` / `criteria` are the rule arrays validated by `CreateChallengeSchema`. `status` is computed in SQL from `closes_at` against `datetime('now')`.

### `GET /v1/challenges`
List challenges, newest number first.

- **Auth:** Public (IP rate-limited).
- **Query:** `status` — `open`, `closed`, or `all` (default; anything else reads as `all`).
- **Response 200:** `{ challenges: [{ …challenge, best: LeaderboardEntry | null }] }` — `best` is the top of the leaderboard.
- **Errors:** `429 RATE_LIMIT_CHALLENGE_VIEW`.

### `POST /v1/challenges`
Create a challenge from a turn-1 save.

- **Auth:** Session.
- **Body:** `multipart/form-data` — `meta` (JSON, `CreateChallengeSchema`: `title` 1–120, `description` ≤4000, `duration_days` 1–365 (default 30), `objectives` 1–20, `criteria` ≤10 with each kind at most once), `data` (gzipped `FullGameData` JSON, same caps and parser-version check as the game upload), `save` (the map ZIP, ≤50 MB).
- **Response 201:** `{ challenge }`.
- **Errors:** `400` (`INVALID_FORM`, `MISSING_META`, `MISSING_DATA`, `MISSING_SAVE`, `INVALID_JSON`, `INVALID_META`, `EMPTY_PAYLOAD`, `INVALID_BLOB`, `STALE_PARSER`, `INVALID_MAP` — carries `{ problems: string[] }`), `401 UNAUTHORIZED`, `413` (`BLOB_TOO_LARGE`, `ZIP_TOO_LARGE`, `DECOMPRESSED_TOO_LARGE`), `429 RATE_LIMIT_CHALLENGE_CREATE` (5/hr per user), `500` (`R2_FAILED`, `D1_FAILED`).
- **Notes:** A blob parsed before `CHALLENGE_MIN_PARSER_VERSION` is refused (`STALE_PARSER`), same floor as the run upload. `validateChallengeMap` refuses a save that isn't turn 1, is over, has more than one human, or more than one AI — every problem is listed. The setup is extracted from the blob, not supplied by the client. The number is assigned as `MAX(number) + 1` (floor 27) in the insert. The map goes to R2 at `challenges/{challenge_id}/map.zip`; the parsed blob is not kept. Writes a `challenge_create` audit event (kept forever).

### `GET /v1/challenges/:number`
One challenge with its leaderboard.

- **Auth:** Public (owner extras).
- **Path:** `number` (1–6 digits).
- **Response 200:** `{ challenge, leaderboard: LeaderboardEntry[], viewer: { can_manage, runs: LeaderboardEntry[] } | null }` — `leaderboard` is the best run per user ranked by `score_turn` then `submitted_at`; `LeaderboardEntry` = `{ rank, submission_id, game_id, game_name, score_turn, earliest_turn, submitted_at, user: { user_id, display_name, avatar_url, slug } }`. `viewer` is `null` anonymously; `can_manage` is true for the creator and for a site admin.
- **Errors:** `404 NOT_FOUND`, `429 RATE_LIMIT_CHALLENGE_VIEW`.

### `PATCH /v1/challenges/:number`
Edit a challenge.

- **Auth:** Session + creator (or site admin). Non-creator or missing challenge → `404` (does not distinguish).
- **Body:** `PatchChallengeSchema` — any subset of the create `meta` fields, ≥1 required. `duration_days` re-derives `closes_at` from `created_at` — extending a quiet challenge or closing one early — and is refused on a closed one (`409 CHALLENGE_CLOSED`): a final leaderboard stays final.
- **Response 200:** `{ challenge }`.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND`, `400` (`INVALID_JSON`, `INVALID_BODY`), `409` (`CHALLENGE_RULES_LOCKED`, `CHALLENGE_CLOSED`).
- **Notes:** `objectives` and `criteria` lock once a run has been submitted — every run on the board was scored against them. Title and description stay editable. Writes a `challenge_admin` audit event (kept forever).

### `DELETE /v1/challenges/:number`
Delete a challenge, its submissions, and its map.

- **Auth:** Session + creator (or site admin); `404` otherwise. The creator only while no run has been submitted; an admin always.
- **Response 200:** `{ deleted: true }`.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND`, `409 CHALLENGE_HAS_RUNS`.
- **Notes:** Submission rows go with the challenge; the runs themselves stay in their owners' libraries (still public, still in their `Challenge #N` collection). The R2 map is deleted after the row. Writes a `challenge_admin` audit event.

### `GET /v1/challenges/:number/map`
Download the map ZIP.

- **Auth:** Session (the raw save carries the creator's `online_id`, the same reason `GET /v1/games/:id/download` requires one).
- **Response 200:** `application/zip` with the `Email` attribute of every `<Player>` blanked, for every downloader including the creator; `Content-Disposition: attachment; filename="Challenge N title.zip"` (via `buildSaveFilename`).
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND`, `429` (`RATE_LIMIT_USER` / `_IP`), `500 SAVE_UNREADABLE` (a stored map the blanking cannot read).
- **Notes:** Shares the game download budgets (50/hr per user, 100/hr per IP) and records a `download` event, so a map download and a save download draw on one allowance. A refused download (`500 SAVE_UNREADABLE`) records one too.

---

## Site admin: games — `/v1/admin/games/*`

All **Site admin** (`ADMIN_DISCORD_ID`). Non-admins receive `404 NOT_FOUND` (existence hidden).

### `GET /v1/admin/games/out-of-date`
Games across all users whose `parser_version` differs from a target.

- **Query:** `version` (required); optional section filters — see below.
- **Response 200:** `AdminGameListResponse` — `{ games: AdminGameListItem[] }` (GameListItem + `user_id`, `owner_display_name`).
- **Errors:** `404 NOT_FOUND`, `400 INVALID_QUERY`.

### `GET /v1/admin/games/all`
All game ids/names (drives the reindex sweep).

- **Query:** optional section filters — see below.
- **Response 200:** `AdminGameIdListResponse` — `{ games: [{ game_id, game_name }] }`.
- **Errors:** `404 NOT_FOUND`, `400 INVALID_QUERY`.

**Section filters** (both list endpoints, all optional, AND-composed) let the admin page run a sweep over one slice of the corpus at a time:

| Param | Value | Selects |
| --- | --- | --- |
| `user_id` | 21-char id | games owned by that user |
| `tournament_id` | 21-char id | games linked to that tournament's `status='complete'` matches (the same set `/v1/tournaments/:id/stats` aggregates) |
| `from` | `YYYY-MM-DD` | games uploaded on or after that day |
| `to` | `YYYY-MM-DD` | games uploaded on or before that day |

`from`/`to` bound `games.created_at`, which is UTC and is preserved across re-import. Empty values are treated as absent; a malformed value is `400 INVALID_QUERY` rather than a silently unfiltered sweep.

### `POST /v1/admin/games/:id/reindex`
Rebuild a game's D1 pivot tables from its stored blob.

- **Path:** `id` (21-char).
- **Auth:** a logged-in site admin, or `Authorization: Bearer <ADMIN_CLI_TOKEN>` with no session, which is how `./per-ankh admin reindex-all` sweeps the corpus headless. The token works the same way it does on [`reparse-upload`](#post-v1admingamesuser_idreparse-upload); the session path is tried first.
- **Response 200:** `{ reindexed: true }`.
- **Errors:** `404 NOT_FOUND` (neither credential satisfied, or no such game) / `BLOB_MISSING`, `500 REINDEX_FAILED`.
- **Notes:** Re-runs only the D1 pivot (no re-parse, no re-upload); R2 is untouched, and the only writes to the `games` row are `updated_at` and `turn_style`, the column read from the blob's setup bag. Clears every stats bundle. Audited as `admin_reindex`, with `acting_user_id` and `acting_via` (`"session"` or `"cli"`) in the metadata.

### `GET /v1/admin/games/:id/download`
Download any game's raw ZIP (admin).

- **Path:** `id` (21-char).
- **Response 200:** `application/zip` stream; `Cache-Control: private, max-age=0`.
- **Errors:** `404 NOT_FOUND` / `BLOB_MISSING`.
- **Notes:** No rate limit and no `is_public`/owner gate — retains `online_id`.

### `POST /v1/admin/games/:user_id/reparse-upload`
Re-import a save into a target user's library (admin).

- **Path:** `user_id` (21-char) — the library owner the upload runs as.
- **Auth:** one of the two admin endpoints that accept a credential other than a session; the other is [`reindex`](#post-v1admingamesidreindex). A logged-in site admin (`ADMIN_DISCORD_ID`) works as everywhere else; so does `Authorization: Bearer <ADMIN_CLI_TOKEN>` with no session at all, which is how `./per-ankh admin reparse-all` sweeps the corpus headless (it parses saves locally and posts each one here). The token is scoped to these two endpoints — presenting it at any other `/v1/admin/*` route is a `404` — and is unset by default, in which case only the session path exists. The session path is tried first.
- **Body:** same `multipart/form-data` as [`POST /v1/games`](#post-v1games); `tournament_match_id` is rejected here.
- **Response:** `UploadGameResponse` — same shapes as `POST /v1/games`.
- **Errors:** `404 NOT_FOUND` (neither credential satisfied), `400 INVALID_FORM` (`tournament_match_id` supplied), plus all `POST /v1/games` errors.
- **Notes:** Runs as the target user; upload rate limits are skipped and the action is audited as `admin_reimport` (doesn't count toward the user's upload caps). The audit row's metadata carries `acting_user_id` — the admin's own id, resolved from `ADMIN_DISCORD_ID` on the token path so both credentials name the same principal — alongside `acting_via` (`"session"` or `"cli"`), which is the only field distinguishing them. A save that is not a completed game cannot be reparsed here at all: `challenge_id` is rejected on an admin reparse, and without it the `game_over` gate refuses the upload, so a challenge map or run stays at the parser version it was uploaded with.

---

## Site admin: featured videos — `/v1/admin/featured-videos*`

All **Site admin** (`ADMIN_DISCORD_ID`). Non-admins receive `404 NOT_FOUND` (existence hidden).

The curated set of videos an admin has starred from any video card. Featuring is the only reason a video is stored in D1 at all — every video surface (the home creator strip, a profile's Videos tab, a tournament's playlist) otherwise reads live from the platform and caches in KV. A featured video ages out of the feed it came from (a channel's RSS returns ~15 entries), so each row is a **snapshot** of the fields the platform owns. The user-scoped twin of this set, which a creator curates for their own profile, is [`GET /v1/auth/featured-videos`](#get-v1authfeatured-videos). The uploader's name and avatar are deliberately not snapshotted: a stored `user_id` is joined against `users` at read time (so a rename follows), and `uploader_name`/`uploader_url` carry an unlinked YouTube channel.

Writes are admin-only; the set itself is public — see [`GET /v1/featured-videos`](#get-v1featured-videos).

### `GET /v1/admin/featured-videos`
The whole featured set, newest video first (`published_at DESC`). Uncapped — the set is hand-curated.

- **Response 200:** `{ videos: FeaturedVideo[] }`, each `{ id, title, url, thumbnail_url, published_at, platform }` plus one of three uploader attributions: `user_id, display_name, slug, avatar_url` (a linked Per-Ankh user), `uploader_name, uploader_url` (an unlinked YouTube channel), or nothing at all. The same three-way shape the tournament archive puts on each angle, and the cross-tournament feed on each entry.
- **Errors:** `404 NOT_FOUND`.

### `POST /v1/admin/featured-videos`
Feature a video, by snapshot.

- **Body:** JSON `{ platform, video_id, url, title, published_at }` plus optional `thumbnail_url`, `user_id`, `uploader_name`, `uploader_url` (each defaulting to null). `platform` must have a registered provider (`youtube`); `url`/`thumbnail_url`/`uploader_url` must be http(s) — they're rendered as hrefs.
- **Response 200:** `{ ok: true }`.
- **Errors:** `404 NOT_FOUND`, `400 INVALID_BODY` / `INVALID_JSON`, `415 UNSUPPORTED_MEDIA_TYPE`.
- **Notes:** Upserts on `(platform, video_id)` — re-featuring a video already in the set refreshes its snapshot (and its `featured_at`/`featured_by`) rather than failing. Omitted attribution fields are cleared, not preserved: the write is a whole-row replace, not a patch.

### `DELETE /v1/admin/featured-videos/:platform/:video_id`
Unfeature.

- **Path:** `platform` (lowercase), `video_id` (≤64 chars of `[A-Za-z0-9_-]`).
- **Response 200:** `{ ok: true }`.
- **Errors:** `404 NOT_FOUND` (non-admin only).
- **Notes:** Idempotent — deleting a video that isn't featured still succeeds, so the card star and the Featured tab's Remove don't have to agree on which got there first.

## Site admin: screenshot moderation — `/v1/admin/screenshots*`

All **Site admin** (`ADMIN_DISCORD_ID`). Non-admins receive `404 NOT_FOUND` (existence hidden).

Moderation layer 2's human end: the classifier gates uploads (layer 1) and Cloudflare's CSAM scanning runs on the zone (layer 3); this is what sits between them. A row waiting in this queue was never published — the classifier's uncertain band is stored with `hidden_at` set and no reader renders it — so the queue carries the same weight as the classifier rather than less.

**The two hidden states** are what these endpoints are shaped by (migration `0050`):

| state | columns | meaning |
| --- | --- | --- |
| `in_review` | `hidden_at` set, `hidden_by` null | the classifier queued it. The object is still in R2, so it can be published — and it is returned to its own uploader, holds a quota slot, and pins its game public. |
| `hidden` | `hidden_by` set | an admin took it down. The object is deleted and both URLs purged, so there is nothing to put back — it is returned to nobody, and counts against neither the caps nor `HAS_SCREENSHOTS`. |

A takedown is therefore **not reversible**, and that is not an oversight: the objects are public and edge-cached with no Worker in the image path, so clearing a column cannot stop the edge serving bytes it already has — deleting the object is the only thing that does.

### `GET /v1/admin/screenshots`
The moderation tab's whole payload: the queue that needs a decision, and the starred set that reaches the home page.

- **Auth:** Session + **site admin**.
- **Response 200:** `{ queue: ModerationScreenshot[], featured: ModerationScreenshot[] }`, each row `{ screenshot_id, game_id, url, thumb_url, width, height, caption, created_at, status: "published"|"in_review"|"hidden", featured_at, uploader: { user_id, display_name, slug }, game: { game_name, display_name, user_nation, total_turns }, clef: { is_old_world, contains_nsfw, contains_gore, is_a_photograph, game_screenshot_confidence, tripped: string[] }, reports: [{ reason, created_at, reporter: { user_id, display_name, slug } }] }`.
- **Errors:** `404 NOT_FOUND`.
- **Notes:** Two lists because they are two jobs in two orders — the queue oldest first (a queue is served in the order it arrived, which is what `idx_screenshot_reports_open` is sorted for), the featured set newest first. The queue's legs are the classifier's `in_review` rows and anything with an **open** report; a taken-down row is in neither, because a takedown resolves the reports that prompted it, so a closed decision never comes back asking to be made again. A published screenshot with an open report appears in **both** lists, which is accurate — it needs a decision and it is on the home page; nothing else overlaps, since a hidden row cannot be starred. `clef` is the probabilities stored at upload, never recomputed, plus `tripped` re-derived against the bands **as they stand now** — which is why the row stores numbers rather than a verdict, and an empty `tripped` on an `in_review` row means the band that queued it has since moved. Identity is joined live, not snapshotted, so a rename follows (the featured-videos stance). Uncapped and outside every read budget: the gate is `isSiteAdmin`, and the 5-per-game cap bounds the table at ~5k rows.

### `POST /v1/admin/screenshots/:screenshot_id/moderate`
One decision on one screenshot.

- **Auth:** Session + **site admin**.
- **Path:** `screenshot_id` (21-char). Deliberately not nested under the game: an admin reaches a screenshot from the queue, which spans every game, and `screenshot_id` is a primary key — a game id would be a second value to carry for no authorization it could add.
- **Body:** JSON `{ action }`, one of `takedown`, `approve`, `star`, `unstar`, `resolve_reports`.
- **Response 200:** `{ ok: true }`.
- **Errors:** `404 NOT_FOUND` (non-admin, or no such screenshot), `409 OBJECT_REMOVED` (`approve` on a taken-down row — the image was deleted, so there is nothing to publish), `409 SCREENSHOT_HIDDEN` (`star` on a hidden row), `400 INVALID_BODY` / `INVALID_JSON`, `415 UNSUPPORTED_MEDIA_TYPE`.
- **Notes:** One endpoint for the five rather than five endpoints, because they are one decision about one row and two of them are not independent — a `takedown` clears the star and resolves the open reports, so the combinations that would need refusing across separate routes don't exist here.
  - **`takedown`** is the terminal decision and takes the same three steps as the owner's delete: `hidden_at` + `hidden_by` in D1 (`COALESCE`, so a repeat doesn't rewrite who decided), then the R2 object, then purge-by-URL of **both** public URLs. It also clears `featured_at`/`featured_by` — a hidden row has no object, so a starred one could only render broken — and resolves every open report. Re-running it is the only recovery path a half-failed purge has (the purge logs rather than throws), so a repeated `takedown` re-deletes and re-purges rather than short-circuiting. It is named for the decision, not for the column: `hidden_at`/`hidden_by` are the state it writes, and the state is accurately "hidden", but nothing here can be un-hidden.
  - **`approve`** publishes what the classifier queued, and is refused on a taken-down row.
  - **`star`/`unstar`** are the home strip's curation. `star` uses `COALESCE` so re-starring keeps the timestamp the strip orders by. Reached from two places: the moderation tab's starred list, and the star on a gallery tile (`featured` on the two gallery reads is what fills it) — the queue lists only what needs a decision and what is already starred, so a published, unreported screenshot can be starred solely from the tile.
  - **`resolve_reports`** means the reports were read and the image stays up.

  Writes a `screenshot_moderate` audit event carrying the action (`KEEP_FOREVER` — a moderation decision is an accountability record).

## Site admin: guide moderation — `/v1/admin/guides*`

All **Site admin** (`ADMIN_DISCORD_ID`). Non-admins receive `404 NOT_FOUND` (existence hidden).

Guide text is screened on every publish and has no admin review before publication. This is what follows: a viewer's report opens a queue row, and an admin resolves it or takes the guide down. A takedown **closes the row**: the guide is not returned to its author as a draft, and its images are deleted and purged.

### `GET /v1/admin/guides`
The Guides tab's payload.

- **Auth:** Session + **site admin**.
- **Response 200:** `{ queue: ModerationGuide[], featured: ModerationGuide[] }`, each row `{ guide_id, slug, title, published_at, first_published_at, featured, author: { user_id, display_name, slug }, reports: [{ reason, created_at, reporter: { user_id, display_name, slug } }] }`.
- **Errors:** `404 NOT_FOUND`.
- **Notes:** `queue` is published guides with an open report, oldest report first; `featured` is the home panel's featured set, newest star first. A featured guide with an open report is in both.

### `POST /v1/admin/guides/:id/moderate`
One decision on one guide.

- **Auth:** Session + **site admin**.
- **Body:** JSON `{ action }`, one of `takedown`, `star`, `unstar`, `resolve_reports`.
- **Response 200:** `{ ok: true }`.
- **Errors:** `404 NOT_FOUND` (non-admin, or no such guide), `409 GUIDE_NOT_PUBLISHED` (`star` on a draft or a taken-down guide), `400 INVALID_BODY` / `INVALID_JSON`, `415 UNSUPPORTED_MEDIA_TYPE`.
- **Notes:**
  - **`takedown`** sets `taken_down_at` + `taken_down_by` (`COALESCE`, so a repeat keeps the first decision), clears the star, deletes the `guide_images` rows, deletes and purges every object under `guides/{guide_id}/`, and resolves the open reports. Not reversible. Re-running it re-deletes and re-purges, which is the recovery for a half-failed purge.
  - **`star`/`unstar`** are the home panel's curation. `star` uses `COALESCE`, so pressing it twice keeps the timestamp the panel orders by. Reached from the Guides tab and from the star on the guide's own page.
  - **`resolve_reports`** means the reports were read and the guide stays up.

  Writes a `guide_moderate` audit event carrying the action (`KEEP_FOREVER`).

## Site admin: ratings — `/v1/admin/ratings/rebuild`

All **Site admin** (`ADMIN_DISCORD_ID`). Non-admins receive `404 NOT_FOUND` (existence hidden).

### `POST /v1/admin/ratings/rebuild`
Rebuild the rating cache and every player's suggested-opponent list now, instead of waiting for the nightly cron.

- **Auth:** Session + **site admin**.
- **Response 200:** `{ users, ratable_duels, recommended, stats }` — how many players were rated, how many duels the model could reconstruct, how many ended up with a list, and the extraction diagnostics (`tournament`, `casual`, `deduped`, `casual_games_scanned`, `unresolved_opponent`, `ambiguous_online_id`).
- **Errors:** `404 NOT_FOUND` (non-admin), `500 REBUILD_FAILED`.
- **Notes:** Idempotent and full-replace; takes no body. Run it after the reindex sweep has backfilled `player_summaries.online_id`, which is what lets a casual game's opponent be identified at all. Audited as `ratings_rebuild`. The nightly cron runs the same job unaudited — the audit trail records people, not schedules.

### `GET /v1/admin/health`
The admin Health tab: 5xx responses by route and refused downloads by game or challenge, each counted over the last 24 hours and the last 7 days.

- **Auth:** Session + **site admin**.
- **Response 200:** `{ server_errors: [{ route, status, error_code, last_24h, last_7d }], refused_downloads: [{ game_id, challenge_id, game: { display_name, game_name, user_nation, total_turns } | null, challenge: { number, title } | null, refused, last_24h, last_7d }] }`, each list ordered by `last_7d`, highest first.
- **Errors:** `404 NOT_FOUND` (non-admin).
- **Notes:**
  - `server_errors` reads `security_events` (`SECURITY_DB`) and selects on `status >= 500` rather than on `reason = 'server_error'`, because a route-scoped reason takes precedence over the status reasons ([`security-events.md`](./security-events.md#reason-vocabulary--precedence)). `error_code` is `meta.error_code`, the code the response carried. It is `null` for the safety-net 500 (an unhandled throw, the one 5xx not built by `errorResponse`) and for rows written before the tee recorded codes. That read is outside `instrumentD1`, so it is not in the access log's `d1_ms` (the coverage note in `cloud/src/d1.ts`).
  - `refused_downloads` reads the `download` rows in `events` whose metadata carries `refused` (`SAVE_UNREADABLE` today, from the Player Email blanking). A save download sets `game_id`; a challenge map download sets `challenge_id`. `game` and `challenge` are the row as it stands now, and `null` once it has been deleted.
  - Uncapped. The 5xx list is bounded by routes times error codes, and the download list by the games and challenges that had a refusal.

---

## Diagnostics

### `POST /v1/csp-report`
Receive CSP violation reports from browsers.

- **Auth:** Public (no auth, no rate limit).
- **Body:** raw text — legacy `application/csp-report` (single object) or Reporting-API `application/reports+json` (array); max 64 KB.
- **Response:** `204 No Content` (also for empty/unknown/zero-violation bodies).
- **Errors:** `413` (> 64 KB), `400` (unreadable / invalid JSON).
- **Notes:** Each violation is logged as `csp_violation`. No CORS headers on the response itself.

