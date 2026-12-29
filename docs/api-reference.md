# API Reference

The Per-Ankh HTTP API — the Cloudflare Worker under `cloud/`, served at `https://api.per-ankh.app`.

This doc tracks `main`. When the code and this doc disagree, **the code wins**. File a fix against this doc.

Each endpoint entry says who may call it, what it accepts, what it returns, and its errors and limits. Why an endpoint behaves the way it does is in the comment at the top of its handler.

Two tests check this doc against the code. `cloud/src/routes-doc.test.ts` checks that the `### METHOD /path` headings match the `ROUTES` table in `cloud/src/index.ts`: one heading per route, no more and no fewer. `cloud/src/rate-limits-doc.test.ts` checks that the [rate-limit table](#rate-limiting) has a row for every `events` bucket and names every AI budget. Nothing checks the rest of the text.

## Contents

- [Conventions](#conventions) — base URL, auth tiers, error envelope, identifiers, rate limits, CORS, caching, PII
- [Authentication](#authentication--v1auth) — `/v1/auth/*`
- [Games](#games--v1games) — `/v1/games/*`
- [Articles](#articles--v1articles) — `/v1/articles/*`
- [Collections](#collections--v1collections) — `/v1/collections`
- [Users & profiles](#users--profiles) — `/v1/users/*` (public)
- [Global stats](#global-stats--v1stats) — `/v1/stats`
- [Ad-hoc queries](#ad-hoc-queries--v1query) — `/v1/query`
- [Discord bot](#discord-bot--v1discordinteractions) — `/v1/discord/interactions`
- [Account](#account) — `/v1/users/me/online-ids`, profile URL, rules acceptance, your articles, settings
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
- [Site admin: article moderation](#site-admin-article-moderation--v1adminarticles) — `/v1/admin/articles*`
- [Site admin: ratings](#site-admin-ratings--v1adminratingsrebuild) — `/v1/admin/ratings/rebuild`
- [Site admin: health](#site-admin-health--v1adminhealth) — `/v1/admin/health`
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

Every endpoint below is tagged with one of:

- **Public** — no session required.
- **Public (owner extras)** — works anonymously, but a valid session widens the response: the owner sees their private games, tournament admins see admin-only fields. Anonymous callers see the public-only shape.
- **Session** — any logged-in user. Anonymous → `401 UNAUTHORIZED`.
- **Site admin** — the `ADMIN_DISCORD_ID` secret. Non-admins get `404` unless noted otherwise.
- **Tournament admin** — the tournament's creator or a granted co-admin. Non-admins → `403 NOT_TOURNAMENT_ADMIN`. A tournament id that does not exist gets the same `403`.
- **Tournament creator** — creator or site admin only (co-admins excluded).
- **Match participant** — either match slot's claiming user (a fallback tier on the schedule endpoint).
- **Beta** — the tournament-create allowlist. Gates tournament creation only.

### Authentication model

Auth is a session cookie (name `session`; `session_staging` on staging), `Domain=per-ankh.app`, `HttpOnly`, `SameSite=Lax`, `Secure` on HTTPS, 30-day TTL. Obtain it via the Discord OAuth flow (`POST /v1/auth/discord/start` → Discord → `POST /v1/auth/discord/callback`), or locally via `GET /v1/auth/dev/login` (disabled on HTTPS). `is_admin` / `is_beta` on `GET /v1/auth/me` are for the frontend only. The Worker checks both again on every call that needs them.

### Request format

- JSON bodies: `Content-Type: application/json`. Non-JSON where a body is required → `415 UNSUPPORTED_MEDIA_TYPE`; malformed JSON → `400 INVALID_JSON`; schema failure (Valibot) → `400 INVALID_BODY`.
- `POST /v1/games` and `POST /v1/admin/games/:user_id/reparse-upload` take `multipart/form-data`.

### Response & error envelope

Success bodies are endpoint-specific JSON (or a binary stream for downloads/exports). Errors are `{ "error": string, "code"?: string }`, with optional extra fields (e.g. `qualifier_count`). Unhandled `500`s also include `request_id` in the body.

Every response that belongs to a single caller carries an `X-Request-Id` header. A response with a `public` directive does not, because a shared cache may store it. [Caching](#caching) lists those directives. On the same endpoints, an error response and a `private` response carry the header. To report a problem, quote the id from a `private` response; on a shared one, quote the URL and the time.

### Identifiers

- Game, tournament, slot, match, user ids are **21-char nanoids** (`[A-Za-z0-9_-]{21}`).
- Tournament **slugs** match `^[a-z0-9][a-z0-9-]{0,63}$`. Every public per-tournament **read** takes either form — the id or the slug — including the detail read, whose heading keeps `:slug` as its route key. Tournament **mutations**, plus the `/export` and `/admins` reads, take the 21-char id alone.
- Match **part** ids are `[A-Za-z0-9_-]{1,40}`.

### Profile slugs

A user's `slug` is the `<slug>` in `per-ankh.app/u/<slug>`. It is a separate namespace from tournament slugs, matches `^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$` (3–30 chars), is unique across users, and is public on every payload that names a person. It may be `null` on any payload that carries one.

At first login the Worker derives one from the effective display name. A user whose name does not produce a valid, unreserved, unclaimed slug gets none. Any user can set or change their slug with [`POST /v1/users/me/slug`](#post-v1usersmeslug) (7-day cooldown between changes) and release it with [`DELETE /v1/users/me/slug`](#delete-v1usersmeslug). A released name can be claimed by anyone at once, so `/u/<name>` may later name someone else. `/users/<user_id>` never moves, and [`GET /v1/users/:user_id`](#get-v1usersuser_id) serves every profile.

### Rate limiting

Limits count recent requests per user, per IP or globally. Most count rows of the `events` table over the last 60 minutes. The `ai_usage` limits count the `ai_usage` table: the question limits over the last 24 hours or 60 minutes, and the spend budgets over the UTC calendar day or month. The article publish caps count the `article_publishes` table, and the slug rename cooldown reads the time of the user's last change. These two are not in the table. The Errors lines of [`POST /v1/articles/:id/publish`](#post-v1articlesidpublish) and [`POST /v1/users/me/slug`](#post-v1usersmeslug) give them. Over a limit → `429` with an endpoint-specific `code`, listed on each endpoint's Errors line. [`POST /v1/discord/interactions`](#post-v1discordinteractions) is the exception: it answers `200` with a message.

Per IP means the visitor's address. When `per-ankh.app` server-renders a page, its requests count against the visitor's address as well. The frontend Worker forwards that address, authenticated with the `SSR_TRUSTED_KEY` shared secret. Unless both Workers have the secret, nothing is forwarded.

Known link-preview User-Agents (`isScraperUA`, `cloud/src/games.ts`) are exempt from the limits counted in reads, and those reads write no `events` row. The frontend Worker does not forward the visitor's User-Agent, so the exemption applies only to a caller that reaches the API directly.

A var can be overridden with `wrangler secret put` without a redeploy, until the next deploy restores the `cloud/wrangler.toml` value. A constant changes only with a deploy. The reason for each limit and its value is in the comment beside it.

| Bucket | Limit | Set by | Endpoints |
| --- | --- | --- | --- |
| `upload`, `reimport` | 100 / hr per user, 200 / hr per IP, 5000 / hr global, counting uploads, re-imports and dedup relinks that succeed | vars `PER_USER_UPLOADS_PER_HOUR`, `PER_IP_UPLOADS_PER_HOUR`, `GLOBAL_UPLOADS_PER_HOUR` | `POST /v1/games` |
| `visibility_change` | 60 / hr per user, counting changes that are applied | constant `PER_USER_PATCH_PER_HOUR` | `PATCH /v1/games/:id` with `is_public` |
| `uploader_change` | 20 / hr per user, counting changes that are applied | constant `PER_USER_UPLOADER_CHANGE_PER_HOUR` | `PATCH /v1/games/:id` with `uploader_player_index` |
| `download` | 50 / hr per user, 100 / hr per IP | constants `PER_USER_DOWNLOADS_PER_HOUR`, `PER_IP_DOWNLOADS_PER_HOUR` | `GET /v1/games/:id/download`, `GET /v1/challenges/:number/map` |
| `anon_read` | 200 reads / hr per IP | constant `ANON_READS_PER_HOUR` | `GET /v1/games/:id` (non-owner), `GET /v1/games/public-recent`, `GET /v1/games/browse` (signed out) |
| `game_list_view` | 300 reads / hr per user | constant `GAME_LIST_VIEW_PER_USER_PER_HOUR` | `GET /v1/games/browse` (signed in), `GET /v1/users/me/latest-public-game` |
| `og_card_view` | 600 reads / hr per IP | var `OG_CARD_VIEW_PER_HOUR` | `GET /v1/games/:id/card.png`, `GET /v1/articles/:id/card.png` |
| `map_picture_view` | 600 reads / hr per IP | var `MAP_PICTURE_VIEW_PER_HOUR` | `GET /v1/games/:id/map.png` |
| `momentum_summary_view` | 600 reads / hr per IP | var `MOMENTUM_SUMMARY_VIEW_PER_HOUR` | `GET /v1/games/:id/momentum-summary` |
| `tournament_link_view` | 600 reads / hr per IP | var `TOURNAMENT_LINK_VIEW_PER_HOUR` | `GET /v1/games/:id/tournament-link` |
| `challenge_link_view` | 600 reads / hr per IP | var `CHALLENGE_LINK_VIEW_PER_HOUR` | `GET /v1/games/:id/challenge-link` |
| `screenshot_view` | 600 reads / hr per IP | var `SCREENSHOT_VIEW_PER_HOUR` | `GET /v1/games/:id/screenshots`, `GET /v1/users/:user_id/screenshots` |
| `screenshot_upload_attempt` | 20 / hr per user, counting every request that passes the terms, ownership, visibility and cap checks | var `PER_USER_SCREENSHOTS_PER_HOUR` | `POST /v1/games/:id/screenshots` |
| `screenshot_report` | 20 / hr per user, counting reports that were filed or corrected | var `PER_USER_SCREENSHOT_REPORTS_PER_HOUR` | `POST /v1/games/:id/screenshots/:screenshot_id/report` |
| `article_image_upload_attempt` | 40 / hr per user, counting every request that passes the terms, ownership and cap checks | var `PER_USER_ARTICLE_IMAGES_PER_HOUR` | `POST /v1/articles/:id/images` |
| `article_export` | 30 / hr per user | var `ARTICLE_EXPORTS_PER_HOUR` | `GET /v1/articles/:id/export` |
| `article_report` | 20 / hr per user, counting reports that were filed or corrected | var `PER_USER_ARTICLE_REPORTS_PER_HOUR` | `POST /v1/articles/:id/report` |
| `global_stats_view` | 600 reads / hr per IP | var `GLOBAL_STATS_VIEW_PER_HOUR` | `GET /v1/stats`, `GET /v1/stats/records` |
| `season_view` | 600 reads / hr per IP | var `SEASON_VIEW_PER_HOUR` | `GET /v1/stats/players` |
| `home_summary_view` | 600 reads / hr per IP | var `HOME_SUMMARY_VIEW_PER_HOUR` | `GET /v1/home-summary` |
| `ad_hoc_query_view` | 300 reads / hr per IP | var `AD_HOC_QUERY_PER_HOUR` | `GET /v1/query`, `GET /v1/query/catalog` |
| `ai_usage` (questions) | 30 / 24 hr per user, 60 / hr per IP, 300 / hr global, counting questions that reach the model | vars `PER_USER_QUERY_ASKS_PER_DAY`, `PER_IP_QUERY_ASKS_PER_HOUR`, `GLOBAL_QUERY_ASKS_PER_HOUR` | `POST /v1/query/ask`; `POST /v1/discord/interactions` (per user and global only) |
| `discord_ask` | 30 / hr per user, counting `/per-ankh ask` commands and "Show" clicks from a Discord user who has an account | var `PER_USER_DISCORD_ASKS_PER_HOUR` | `POST /v1/discord/interactions` |
| `ai_usage` (spend) | $10 / UTC month over every AI feature; $0.50 / UTC day each over Explore ask, over the three classifier features, and over the momentum summary; when either budget refuses the momentum summary, the attempt is skipped and the game read is unaffected | vars `AI_MONTHLY_BUDGET_USD` (whole USD), `ASK_DAILY_BUDGET_CENTS`, `CLASSIFIER_DAILY_BUDGET_CENTS`, `MOMENTUM_SUMMARY_DAILY_BUDGET_CENTS` (whole cents) | `POST /v1/query/ask` and `POST /v1/discord/interactions`; the classifier features `POST /v1/games/:id/screenshots`, `POST /v1/articles/:id/images`, `POST /v1/articles/:id/publish`; and the momentum summary attempt a signed-in `GET /v1/games/:id` starts |
| `user_search` | 60 / hr per user, counting searches whose `q` has 2+ characters | constant `USER_SEARCH_PER_USER_PER_HOUR` | `GET /v1/users/search` |
| `user_search_public` | 300 / hr per user, counting searches whose `q` has 2+ characters | constant `PUBLIC_USER_SEARCH_PER_USER_PER_HOUR` | `GET /v1/users/public-search` |
| `slug_claim_attempt` | 15 / hr per user, counting attempts | constant `SLUG_CLAIM_ATTEMPTS_PER_USER_PER_HOUR` | `POST /v1/users/me/slug`, `DELETE /v1/users/me/slug` |
| `tournament_list_view` | 600 reads / hr per IP | var `TOURNAMENT_LIST_VIEW_PER_HOUR` | `GET /v1/tournaments` |
| `tournament_view` | 2400 reads / hr per IP | var `TOURNAMENT_VIEW_PER_HOUR` | `GET /v1/tournaments/:id/page`, `GET /v1/tournaments/:slug`, `GET /v1/tournaments/:id/standings`, `GET /v1/tournaments/:id/bracket`, `GET /v1/tournaments/:id/rounds`, `GET /v1/tournaments/:id/matches`, `GET /v1/tournaments/:id/matches/:match_id`, `GET /v1/tournaments/:id/latest-game`, `GET /v1/tournaments/:id/stats`, `GET /v1/tournaments/:id/stats/games`, `GET /v1/tournaments/:id/stats/records`, `GET /v1/tournaments/:id/video-archive`, `GET /v1/tournaments/:id/predictions`, `GET /v1/users/:user_id/tournaments` |
| `tournament_create` | 5 / hr per user, counting tournaments created | constant `TOURNAMENT_CREATE_PER_USER_PER_HOUR` | `POST /v1/tournaments` |
| `tournament_admin` | 30 / hr per user, counting writes that succeed | constant `TOURNAMENT_ADMIN_ACTIONS_PER_HOUR` | `PATCH /v1/tournaments/:id`, `POST /v1/tournaments/:id/start`, `POST /v1/tournaments/:id/transition-championship`, `POST /v1/tournaments/:id/slots`, `POST /v1/tournaments/:id/slots/reorder`, `POST /v1/tournaments/:id/slots/swap`, `PATCH /v1/tournaments/:id/slots/:slot_id`, `DELETE /v1/tournaments/:id/slots/:slot_id`, `POST /v1/tournaments/:id/slots/:slot_id/withdraw`, `DELETE /v1/tournaments/:id/slots/:slot_id/withdraw`, `POST /v1/tournaments/:id/rounds/:round_id/matches`, `PATCH /v1/tournaments/:id/matches/:match_id`, `PATCH /v1/tournaments/:id/matches/:match_id/map`, `POST /v1/tournaments/:id/matches/:match_id/map/redraw`, `POST /v1/tournaments/:id/admins`, `DELETE /v1/tournaments/:id/admins/:user_id`; counted but never refused: `DELETE /v1/tournaments/:id`, `PATCH /v1/tournaments/:id/matches/:match_id/schedule`; checked but not counted: `GET /v1/tournaments/:id/admins` |
| `tournament_schedule` | 60 / hr per user, counting writes that succeed | constant `TOURNAMENT_SCHEDULE_ACTIONS_PER_HOUR` | `PATCH /v1/tournaments/:id/matches/:match_id/schedule`, `POST /v1/tournaments/:id/matches/:match_id/parts/:part_id/casters/me`, `DELETE /v1/tournaments/:id/matches/:match_id/parts/:part_id/casters/me` |
| `tournament_prediction` | 120 / hr per user, counting writes that commit | constant `TOURNAMENT_PREDICTION_ACTIONS_PER_HOUR` | `POST /v1/tournaments/:id/matches/:match_id/prediction`, `DELETE /v1/tournaments/:id/matches/:match_id/prediction`, `POST /v1/tournaments/:id/predictions/champion`, `DELETE /v1/tournaments/:id/predictions/champion` |
| `tournament_export` | 30 / hr per user, counting exports that succeed | constant `TOURNAMENT_EXPORT_PER_HOUR` | `GET /v1/tournaments/:id/export` |
| `challenge_view` | 600 reads / hr per IP | var `CHALLENGE_VIEW_PER_HOUR` | `GET /v1/challenges`, `GET /v1/challenges/:number` |
| `challenge_create` | 5 / hr per user, counting challenges created | constant `CHALLENGE_CREATE_PER_USER_PER_HOUR` | `POST /v1/challenges` |

### CORS

Paths that a browser calls use credentialed CORS. The Worker echoes the request `Origin` when it is in `ALLOWED_ORIGINS` (production: `https://per-ankh.app`, `http://localhost:1420`). This lets the browser send the session cookie from `per-ankh.app` to `api.per-ankh.app`. Browsers enforce CORS; a non-browser client is unaffected.

### Caching

A shared cache runs in front of the Worker (`[cache]` in `cloud/wrangler.toml`). Its key is the path, the query string and the Worker version, so each deploy starts with an empty cache. `Cookie` and `Authorization` are not in it, and `Vary` is honored. On a hit the Worker does not run. A cached response spends no rate limit, and nothing checks the session. So an anonymous caller can get a stored `200` from the three Session endpoints in the table below: `GET /v1/stats`, `GET /v1/stats/records` and `GET /v1/query`.

Every response is `Cache-Control: private, no-store` except the ones below. The route table marks these as shareable (`sharedCache`, `cloud/src/index.ts`), and `cloud/src/shared-cache-routes.test.ts` checks the list.

| Endpoint | Directive |
| --- | --- |
| `GET /v1/games/public-recent` | `public, max-age=300, s-maxage=60` |
| `GET /v1/games/browse` | `list=everyone`: `public, max-age=300, s-maxage=60`; `list=yours` and `list=both`: `private, no-store` |
| `GET /v1/games/:id` | non-owner: `public, max-age=3600, s-maxage=60`; owner: `private, no-store`; both with `Vary: Cookie, Origin` |
| `GET /v1/games/:id/card.png`, `GET /v1/articles/:id/card.png` | `public, max-age=31536000, s-maxage=86400`; the `302` to the canonical query string is `public, max-age=3600, s-maxage=3600` |
| `GET /v1/games/:id/map.png` | `public, max-age=31536000, s-maxage=86400`; the `302` to the canonical query string is `public, max-age=3600, s-maxage=3600` |
| `GET /v1/stats`, `GET /v1/stats/records` | `public, max-age=0, s-maxage=60` |
| `GET /v1/stats/players` | `public, max-age=300, s-maxage=60` |
| `GET /v1/query` | `public, max-age=0, s-maxage=60` |
| `GET /v1/query/catalog` | `public, max-age=0, s-maxage=300` |
| `GET /v1/home-summary` | `public, max-age=0, s-maxage=60` |
| `GET /v1/creator-videos`, `GET /v1/tournament-videos`, `GET /v1/featured-videos` | `public, max-age=0, s-maxage=60` |
| `GET /v1/featured-screenshots` | `public, max-age=0, s-maxage=60` |
| `GET /v1/articles`, `GET /v1/users/:user_id/articles` | `public, max-age=0, s-maxage=60` |
| `GET /v1/articles/by-slug/:slug` | non-author: `public, max-age=0, s-maxage=60`; author: `private, no-store`; both with `Vary: Cookie, Origin` |

Downloads and exports set their own directive: `private, max-age=300` for the save and challenge-map ZIPs, `private, max-age=0` for the admin download, `private, no-store` for the tournament CSV export and the article export.

### PII

- `online_id` (Steam/GOG/Epic) is removed from game blobs served to anyone but the owner. The save ZIP keeps it, and `GET /v1/games/:id/download` serves the ZIP to any signed-in user once a game is public.
- The `Email` attribute of each `<Player>` in a save ZIP is blanked when the ZIP is served to anyone but its owner.
- Map pins (`pings`) are not removed. A public game serves every seat's pin text, including other players' words, to anonymous and signed-in viewers.
- `discord_id` and `discord_username` appear as fields in admin-tier tournament responses; in the caller's own account reads (`GET /v1/auth/me` returns both, `POST /v1/auth/discord/callback` returns `discord_id`); and in [`GET /v1/users/search`](#get-v1userssearch), which returns both for every matching user to any signed-in caller.
- Two URLs carry the `discord_id`: a custom Discord avatar's `avatar_url` (see [`GET /v1/games`](#get-v1games)), and each opponent's `discord_url` on [`GET /v1/users/me/opponents`](#get-v1usersmeopponents).
- Public tournament payloads carry a `discord_username` under other field names. A linked caster's `name` is the caster's `discord_username`, copied when the caster is added to a match; match payloads serve it, and so does `caster_leaderboard[].name` on [`GET /v1/tournaments/:id/stats`](#get-v1tournamentsidstats). That endpoint's `player_picks[].name` is the slot's `discord_username` as of the match report, for claimed slots too. The `display_name` of a slot no account has claimed falls back to the slot's stored `discord_username`.
- A user's `slug` is public, and is derived from the display name (see [Profile slugs](#profile-slugs)). So `/u/<slug>` can show whether an account with a given display name exists. A user can release their slug.

---

## Authentication — `/v1/auth/*`

### `POST /v1/auth/discord/start`
Begin the Discord OAuth (PKCE) flow.

- **Auth:** Public
- **Body:** JSON `{ redirect_uri: string, next?: string }`. `redirect_uri` required and must be an allowed origin + exactly `/auth/callback`; `next` falls back to `/` unless it is a same-origin path.
- **Response 200:** `{ authorize_url: string }`; sets a short-lived `oauth_pending` cookie (5-min TTL).
- **Errors:** `400 INVALID_BODY` (malformed JSON), `400 MISSING_REDIRECT_URI`, `400 INVALID_REDIRECT_URI`.

### `POST /v1/auth/discord/callback`
Exchange the OAuth code for a session.

- **Auth:** Public (this call establishes the session).
- **Body:** JSON `{ code: string, state: string, redirect_uri: string }` (all required); also requires the `oauth_pending` cookie. `state` and `redirect_uri` must match the values from the `start` call.
- **Response 200:** `{ user_id, discord_id, display_name, avatar_url, slug: string|null, next }`; sets the session cookie and clears `oauth_pending`. `next` is the post-login path from `start`.
- **Errors:** `400` (`INVALID_BODY`, `MISSING_FIELDS`, `MISSING_PENDING`, `PENDING_NOT_FOUND`, `STATE_MISMATCH`, `REDIRECT_URI_MISMATCH`), `403 NOT_GUILD_MEMBER`, `500 CORRUPT_PENDING`, `502` (`TOKEN_EXCHANGE_FAILED`, `NO_ACCESS_TOKEN`, `USER_FETCH_FAILED`, `NO_USER_ID`, `GUILD_CHECK_FAILED`), `500 UPSERT_FAILED`.
- **Notes:** The callback consumes the pending entry, even when `state` or `redirect_uri` does not match. A retry needs a new `start`. When `DISCORD_GUILD_ID` and `DISCORD_BOT_TOKEN` are both set, the Discord user must be a member of that server (the Old World Discord in prod): a non-member gets `403 NOT_GUILD_MEMBER`, and a lookup that does not answer gets `502 GUILD_CHECK_FAILED`. Both refuse before the user upsert, so a refused visitor leaves no `users` row. Every login creates the `Personal` collection if it is missing, links an operator's tournament beta grant for the caller's Discord id, and claims unclaimed slots pre-linked to the caller in tournaments that are not complete. The first login also derives `slug` from the display name (see [Profile slugs](#profile-slugs)).

### `GET /v1/auth/me`
Current session's user profile.

- **Auth:** Session.
- **Response 200:** `{ user_id, discord_id, display_name, discord_username, avatar_url, slug: string|null, is_beta: boolean, is_admin: boolean, default_game_public: boolean, stream_url: string|null, open_to_matches: boolean, timezone: string|null, terms_accepted_at: string|null }`. `discord_username` is the lowercased Discord handle. `slug` is the caller's profile URL, null when they have none. `terms_accepted_at` is when the account last accepted the rules text, an ISO instant, or null.
- **Errors:** `401 UNAUTHORIZED` (also if the session points at a deleted user, which deletes that session).
- **Notes:** On every call, claims unclaimed slots pre-linked to the caller in tournaments that are not complete.

### `GET /v1/auth/dev/login`
Local-only login bypass (no Discord).

- **Auth:** Local only — returns `404 NOT_FOUND` unless `DEV_LOGIN` is set **and** the request is non-HTTPS.
- **Query:** `discord_id` (required, numeric snowflake ≤20 digits), `username` (required, ≤32, lowercased), `display_name` (optional, ≤64, defaults to `username`), `next` (optional, sanitized).
- **Response:** `302` redirect to `<frontendOrigin><next>` with the session cookie set.
- **Errors:** `404 NOT_FOUND`, `400 VALIDATION_ERROR`, `500 UPSERT_FAILED`.
- **Notes:** Does what a real login does (the first-login slug, the `Personal` collection, slot claims), and also adds the user to the tournament beta allowlist (note `dev-login`). See `docs/dev-login.md`.

### `POST /v1/auth/settings`
Update account settings (partial — only the fields sent are written).

- **Auth:** Session.
- **Body:** `UserSettingsSchema` — `{ default_game_public?: boolean, stream_url?: string|null, open_to_matches?: boolean, timezone?: string|null }`. `default_game_public` is the default visibility applied to newly uploaded saves. `stream_url` is the casting stream link (≤500 chars, YouTube/Twitch allowlist, same as match-part streams), attached when the user takes the streamer slot on a match part; `null` clears it. `open_to_matches` is whether other players may be shown this user as a suggested opponent; `false` does not stop the user getting their own suggestions. `timezone` is an IANA zone id (≤64 chars, validated against `Intl`), stored canonicalized, so `america/new_york` is stored as `America/New_York`; `null` clears it.
- **Response 200:** `{ default_game_public: boolean, stream_url: string|null, open_to_matches: boolean, timezone: string|null }` (the full current settings, whichever subset was written).
- **Errors:** `401 UNAUTHORIZED`, `400 INVALID_JSON`, `400 INVALID_BODY`.

### `GET /v1/auth/channels`
List the signed-in user's linked video/stream channels.

- **Auth:** Session.
- **Response 200:** `{ channels: { platform, channel_url, channel_id }[] }`.
- **Errors:** `401 UNAUTHORIZED`.

### `POST /v1/auth/channels`
Add or replace the user's channel for the platform the pasted URL belongs to. One channel per platform: a new URL for a platform replaces the old one.

- **Auth:** Session.
- **Body:** `AddChannelSchema` — `{ url: string }` (required, ≤500 chars). YouTube takes a bare `@handle` or a `youtube.com` URL of the form `/@handle`, `/user/NAME` or `/channel/UC…`. A handle or `/user/` URL needs the Worker's YouTube API key to resolve; a `/channel/UC…` URL does not.
- **Response 200:** `{ channel: { platform, channel_url, channel_id } }`. `channel_url` is `https://www.youtube.com/@handle` for a handle and `https://www.youtube.com/channel/UC…` otherwise.
- **Errors:** `401 UNAUTHORIZED`, `400 INVALID_JSON`, `400 INVALID_BODY`, `422 UNSUPPORTED_PLATFORM` (any URL that is not a recognized channel link, YouTube URLs included), `422 UNRESOLVABLE_CUSTOM_URL` (a `/c/NAME` URL), `422 CHANNEL_NOT_FOUND`, `503 RESOLVE_UNAVAILABLE` (a handle or `/user/` URL with no API key configured), `502 RESOLVE_FAILED` / `RESOLVE_ERROR`.

### `DELETE /v1/auth/channels/:platform`
Remove the user's channel for a platform. Idempotent.

- **Auth:** Session.
- **Path:** `platform` (lowercase letters).
- **Response 200:** `{ ok: true }`.
- **Errors:** `401 UNAUTHORIZED`.

### `GET /v1/auth/featured-videos`
The signed-in user's own featured videos, newest video first (`published_at DESC`). These are the videos [`GET /v1/users/:user_id/videos`](#get-v1usersuser_idvideos) puts first for every visitor. Uncapped.

- **Auth:** Session.
- **Response 200:** `{ videos: { id, title, url, thumbnail_url: string|null, published_at, platform, duration_seconds: null, user_id, display_name, slug: string|null, avatar_url }[] }`. The video fields are a snapshot taken when the video was featured. `user_id`, `display_name`, `slug` and `avatar_url` are the caller's current values. `duration_seconds` is null for every row; see [Video runtimes](#video-runtimes).
- **Errors:** `401 UNAUTHORIZED`.

### `POST /v1/auth/featured-videos`
Feature one of the signed-in user's own videos, named by platform + id.

- **Auth:** Session.
- **Body:** `FeatureMyVideoSchema` — `{ platform, video_id }`. `platform` must have a registered provider (`youtube`); `video_id` is ≤64 chars.
- **Response 200:** `{ ok: true }`.
- **Errors:** `401 UNAUTHORIZED`, `400 VIDEO_NOT_IN_CHANNELS`, `400 INVALID_BODY` / `INVALID_JSON`, `415 UNSUPPORTED_MEDIA_TYPE`.
- **Notes:** The stored title, URL, thumbnail and date come from the caller's channel feeds. A video is accepted in two cases. It is among the 12 most recent uploads of one of the caller's linked channels. Or the caller has featured it before, and the call restores the snapshot stored then. Anything else gets `VIDEO_NOT_IN_CHANNELS`. The check reads each channel's cached feed, the same one [`GET /v1/users/:user_id/videos`](#get-v1usersuser_idvideos) serves. A cached feed is refreshed in the background once it is an hour old. So a new upload can get `VIDEO_NOT_IN_CHANNELS` for an hour or more after it is published. Featuring a video again while it is still in the feed refreshes its snapshot. A repeat call succeeds.

### `DELETE /v1/auth/featured-videos/:platform/:video_id`
Unfeature one of the user's own.

- **Auth:** Session.
- **Path:** `platform` (lowercase), `video_id` (≤64 chars of `[A-Za-z0-9_-]`).
- **Response 200:** `{ ok: true }`.
- **Errors:** `401 UNAUTHORIZED`.
- **Notes:** Idempotent, and scoped to the caller's own rows: unfeaturing a video that is not featured, or one only another user has featured, succeeds and changes nothing. An unfeatured video can be featured again with [`POST /v1/auth/featured-videos`](#post-v1authfeatured-videos), even after it has left the channel feed.

### `POST /v1/auth/logout`
End the current session.

- **Auth:** Public / idempotent — deletes the session if present; anonymous calls still succeed.
- **Response:** `204 No Content`; clears the session cookie.

---

## Games — `/v1/games/*`

### `POST /v1/games`
Upload (or re-import) a parsed save.

- **Auth:** Session.
- **Body:** `multipart/form-data` — `data` (gzipped `FullGameData` JSON, ≤10 MB compressed / ≤50 MB decompressed, validated against `FullGameDataSchema`: `version` literal `2`, `parser_version` in `KNOWN_PARSER_VERSIONS`), `save` (raw ZIP, ≤50 MB), `uploader_player_index` (JSON `number | null`; `null` = observer mode). Optional: `tournament_match_id` (21-char), `tournament_slot_a_player_index` / `tournament_slot_b_player_index` (required for observer/admin tournament uploads); or `challenge_id` (21-char, exclusive with `tournament_match_id`) to submit the save as a run of a [challenge map](#challenge-maps--v1challenges).
- **Response:** `201 { game_id, url }` on first upload, plus `challenge_submitted: true` when the upload carried `challenge_id`. `200 { game_id, url, reimported: true, from_version, to_version }` on re-import. A dedup hit that links the existing game answers `200 { game_id, url, tournament_match_reported: true }` for a tournament match and `200 { game_id, url, challenge_submitted: true }` for a challenge run.
- **Errors:** `400` (`INVALID_FORM`, `MISSING_DATA`, `MISSING_SAVE`, `MISSING_INDEX`, `EMPTY_PAYLOAD`, `INVALID_TOURNAMENT_MATCH_ID`, `INVALID_CHALLENGE_ID`, `INVALID_JSON`, `INVALID_BLOB`, `NOT_COMPLETED`, `INVALID_INDEX_JSON`, `INVALID_INDEX`, `UNKNOWN_PLAYER_INDEX`, the observer and slot-mapping codes `MISSING_PARTICIPANT_INDEX`, `INVALID_OBSERVER_UPLOAD`, `MISSING_SLOT_MAPPING`, `INVALID_SLOT_MAPPING`, and `STALE_PARSER`, `CHALLENGE_WRONG_SEAT`, `CHALLENGE_NOT_MET`, which carries `{ verdict }`), `401 UNAUTHORIZED`, `403 NOT_MATCH_PARTICIPANT`, `404` (`MATCH_NOT_FOUND`, `CHALLENGE_NOT_FOUND`), `409` (`DUPLICATE`, which carries `existing_game_id`; `TOURNAMENT_COMPLETE`, `CHALLENGE_CLOSED`, `WRONG_HUMAN_COUNT`, `OTHER_PLAYER_MISSING`, `NO_WINNER`, `WINNER_NOT_IN_MATCH`; `DOWNSTREAM_BLOCKED`, a result for a championship match whose new winner would unseat the winner already reported in the match it feeds; `UPLOADER_LOCKED_TOURNAMENT`, a re-import of a tournament-linked save that claims a different nation; `UPLOADER_CLAIM_DROPPED`, a re-import that posted `uploader_player_index: null` for a game that records a claimed seat, where the remedy is to make the game an observer upload with `PATCH /v1/games/:id` first), `413` (`BLOB_TOO_LARGE`, `ZIP_TOO_LARGE`, `DECOMPRESSED_TOO_LARGE`, also returned when `data` is not valid gzip), `429` (`RATE_LIMIT_USER` / `RATE_LIMIT_IP` / `RATE_LIMIT_GLOBAL`; `upload` + `reimport` events, 100 / hr per user, 200 / hr per IP and 5000 / hr global; counts uploads, re-imports and dedup relinks that succeeded), `500` (`R2_FAILED`, `D1_FAILED`).
- **Notes:** An unknown `parser_version` is `400 INVALID_BLOB`. Only completed games (`game_over`) are accepted, except challenge runs. Dedup is keyed on the SHA-256 of the raw ZIP per `(user_id, file_hash)`: a same or older parser version is `409 DUPLICATE`, and a newer one re-imports into the same `game_id`. A re-import keeps the game's visibility, collection, display name, `created_at`, tournament match links, challenge submission (and its `created_at`), screenshots with the reports filed against them, and momentum summary. Observer mode records `user_nation`/`user_won` NULL and captures no `online_id`. Tournament-linked uploads are forced `is_public=1` and moved to a `Tournament: {name}` collection. A `challenge_id` upload may be an unfinished game. It must be parsed by `CHALLENGE_MIN_PARSER_VERSION` or newer (`400 STALE_PARSER`) and uploaded from the challenge's seat (`uploader_player_index` = `setup.player_index`). It is scored server-side, and an unmet run is refused with `400 CHALLENGE_NOT_MET` and the full verdict. An accepted run is forced `is_public=1`, moved to a `Challenge #N` collection, and recorded as a submission with its verdict. A dedup hit on an already-uploaded save links that game instead.

### `GET /v1/games`
List a user's games (search + filters + scope).

- **Auth:** Public (owner extras). With `?user_id`, a session is optional and a non-owner or anonymous caller sees `is_public=1` games only. Without `?user_id`, a session is required and the caller's own library is listed.
- **Query:** `user_id` (21-char), `limit` (default 50, max 500), `offset` (default 0), `scope` (`all`|`public`|`vs_ai`|`mp`|`tournament`|`challenge`|`<collection_id>`; a collection id narrows only for the owner, and any other value reads as `all`), `q` (free-text, matched against the game's name, display name and nation; a nation matches on the name the app shows for it or on its token's words), `nation`, `date` (`YYYY-MM-DD`), `result` (`win`|`loss`), `sort` (`date_desc` (default), `date_asc`, `turns_desc`, `turns_asc`, `nation_asc`, `nation_desc`, `name_asc`, `name_desc`, `result_desc`, `result_asc`; any other value is `date_desc`), `players` (`1` adds each row's roster).
- **Response 200:** `GameListResponse`: `{ games: GameListItem[], total: number }`. `uploader_player_index` is the seat the uploader claimed, null for an observer upload. `map_class` is the map script the save recorded. Under `?players=1` a row also carries `players: GameListPlayer[]`, the save's whole roster in `player_index` order, humans and AI, each `{ player_index, player_name, nation, is_human, is_winner, user_id, slug, avatar_url }`. `user_id`, `slug` and `avatar_url` name the account a human seat's `online_id` resolves to when exactly one account has linked that id. An id linked to the uploader does not count on a seat they did not claim. All three are null otherwise, and for every AI seat. A custom avatar's `avatar_url` is a `cdn.discordapp.com/avatars/<discord_id>/<hash>` URL, so it carries that account's `discord_id`. Absent and empty differ: no `players` key means the caller did not ask, and `[]` means the game has no `player_summaries` rows.
- **Errors:** `400 INVALID_USER_ID`, `401 UNAUTHORIZED`.

### `GET /v1/games/public-recent`
Most-recent public games across all users (home-page feed).

- **Auth:** Public. Serves `is_public=1` games only, and leaves out challenge runs.
- **Response 200:** `PublicRecentGamesResponse`: `{ games: PublicRecentGame[] }`, at most 20, newest save date first. Each carries uploader identity (`uploader_user_id`, `uploader_display_name`, `uploader_slug: string|null`, `uploader_avatar_url`) and per-player `vp_series` and `momentum_series` points.
- **Errors:** `429 RATE_LIMIT` (`anon_read`, 200 reads / hr per IP, shared with the other reads the [rate-limit table](#rate-limiting) lists for it).

### `GET /v1/games/browse`
Games across every uploader, as home-feed cards, 20 to a page.

- **Auth:** Public for `list=everyone`. Session for `list=yours` and `list=both`.
- **Query:** `list` (`everyone` (default): every `is_public=1` game, challenge runs left out; `yours`: the caller's own games, private ones included; `both`: the two together), `q` (free text, matched against the game's name and display name, the uploader's name, and every seat's player name and nation; a nation matches on the name the app shows for it or on its token's words), `nation` (a game matches when any seat played it), `map` (a map script's zType; a script stored under more than one value matches all of them; `MAPCLASS_RANDOM` matches Random), `size` (a `MAPSIZE_*` zType; `MAPSIZE_TINY` also matches `MAPSIZE_DUEL`, the older spelling of Tiny), `mode` (`duel`, `ffa` or `single_player`, the roster compositions `GET /v1/stats` slices by; any other value filters nothing), `sort` (`date_desc` (default), `date_asc`, `turns_desc`, `turns_asc`; any other value is `date_desc`), `page` (1-based, default 1; a value that is not a whole number from 1 to 2^53 − 1 is 1).
- **Response 200:** `{ games: PublicRecentGame[], total: number, page_size: number }`. `games` is the `GET /v1/games/public-recent` card shape. `total` counts every game the query matches. A match that more than one player uploaded is one entry per upload.
- **Errors:** `400 INVALID_LIST`, `401 UNAUTHORIZED` (`yours` or `both` without a session), `429 RATE_LIMIT` (signed out: `anon_read`, 200 reads / hr per IP, shared with the other reads the [rate-limit table](#rate-limiting) lists for it), `429 RATE_LIMIT_GAME_LIST` (signed in: `game_list_view`, 300 reads / hr per user).

### `GET /v1/stats/players`
Public site-wide leaderboard of games **played** per user, by category.

- **Auth:** Public.
- **Query:** `since` / `until` (optional, `YYYY-MM-DD`, `until` exclusive): count only games uploaded in the window. A value in any other format is `400 INVALID_QUERY`. `v` (optional) is ignored.
- **Response 200:** `{ players: [{ user_id, display_name, slug, avatar_url, duels_network, duels_cloud, ffas, total, duels_network_at, duels_network_won, duels_cloud_at, duels_cloud_won, ffas_at, ffas_won }] }`. `avatar_url` is the player's Discord avatar, or Discord's default avatar when they have none. `slug` is the profile slug, `null` for a user without one. A match's time is its earliest upload in the window. `<format>_at` is the time of the player's newest match in that format, `null` when the count is 0, and `<format>_won` is whether they won that match. Rows are ordered by `total` descending, then by the time of the player's newest match ascending, then with the winner of that match first, then by `display_name`.
- **Errors:** `400 INVALID_QUERY`, `429 RATE_LIMIT_SEASON` (`season_view`, 600 reads / hr per IP).
- **Notes:** A user is credited for a match in two ways: through the seat they claimed in their own upload, or through a human seat in anyone's upload. In the second case, the seat's online id must be linked to their account and to no other account, and it does not count if they uploaded that save without claiming that seat. A match uploaded by both players counts once per player (deduped on `xml_game_id`). Only public games count: a private upload counts for nobody, and a match counts once any one of its uploads is public. Challenge runs are not counted. `duels_network` and `duels_cloud` count matches of exactly two humans played over `NETWORK` or `PLAY_BY_CLOUD`. Uploads of one match can disagree on the mode. The match is then `NETWORK` if any upload says so, and otherwise `PLAY_BY_CLOUD` if any upload says so. `ffas` counts matches of three or more humans. `total` counts every match, so it includes matches in none of the three: single-player matches, and two-human matches in any other mode, such as hotseat or LAN. A past window's counts can still change, for example when a game's visibility changes or an online id is linked.

### `GET /v1/games/out-of-date`
The caller's games whose `parser_version` differs from a target.

- **Auth:** Session. Lists the caller's own games.
- **Query:** `version` (required).
- **Response 200:** `{ games: [...], total }`, newest upload first, not paginated. Each game has the `GameListItem` fields except `map_class`.
- **Errors:** `401 UNAUTHORIZED`, `400 INVALID_QUERY`.

### `GET /v1/games/:id/download`
Download the save ZIP.

- **Auth:** Session (any logged-in user). The game must be `is_public=1` **or** the caller must be the owner, else `404 NOT_FOUND`.
- **Path:** `id` (21-char).
- **Response 200:** `application/zip` with `Content-Disposition`. The owner gets the stored ZIP as a stream. Anyone else gets it with the `Email` attribute of every `<Player>` blanked.
- **Errors:** `401 UNAUTHORIZED`, `404` (`NOT_FOUND`, `BLOB_MISSING`), `429` (`RATE_LIMIT_USER` / `RATE_LIMIT_IP`; `download`, 50 / hr per user and 100 / hr per IP, shared with the challenge-map download; a `500 SAVE_UNREADABLE` refusal counts), `500 SAVE_UNREADABLE` (a non-owner's download of a stored ZIP the blanking cannot read).
- **Notes:** The ZIP keeps every seat's `online_id`.

### `GET /v1/games/:id`
Fetch the parsed game blob (JSON).

- **Auth:** Public (owner extras). Owner always allowed; non-owner only if `is_public=1`; anonymous on a private game → `401`, signed-in non-owner on a private game → `403`.
- **Path:** `id` (21-char).
- **Response 200:** the stored `FullGameData` JSON with injected top-level fields (`user_id`, `user_nation`, `uploader_nation`, `uploader_player_index`, `user_won`, `user_display_name`, `user_slug`, `user_avatar_url`, `display_name`, `updated_at`); owner additionally gets `is_public`. `uploader_nation` is the claimed seat's nation, null for an observer upload, and `user_nation` falls back to the first human's nation. `updated_at` is the `v` query parameter of [`GET /v1/games/:id/card.png`](#get-v1gamesidcardpng). `momentum_summary` `{ headline, points: [{ start_turn, end_turn, sentence }] }` is present, to every viewer, once the game's momentum summary is stored, and absent before that. `momentum_summary_pending: true` is present when this view may have started a summary attempt, and absent otherwise. `Vary: Cookie, Origin`.
- **Errors:** `404` (`NOT_FOUND`, `BLOB_MISSING`), `401 UNAUTHORIZED`, `403 FORBIDDEN`, `429 RATE_LIMIT` (`anon_read`, 200 reads / hr per IP; charged to non-owner reads, signed in or not).
- **Notes:** Non-owner viewers get `online_id` stripped from the blob. The blob's `pings` (map pins, 2.30.0+) are served whole — every seat's, player-authored note text included.
- **Momentum summary.** A signed-in view of a two-human game with no stored summary may start one summary attempt, which runs after the response is sent. That response carries `momentum_summary_pending`, and [`GET /v1/games/:id/momentum-summary`](#get-v1gamesidmomentum-summary) reports the result. A later signed-in view retries a failed attempt, with two limits. A game whose model reply failed the checks twice is not tried again under the same prompt version and model. A game whose model call errored, timed out or was cancelled waits an hour. Nothing replaces a stored summary on its own, a reparse included.

### `GET /v1/games/:id/card.png`
The game's link-preview image — a PNG render of the home feed's save card.

- **Auth:** Public. Serves `is_public=1` games only; anything else is `404`.
- **Path:** `id` (21-char).
- **Query:** `v` — the game's `updated_at`, which `GET /v1/games/:id` returns — and `c`, the renderer version (`OG_CARD_VERSION` in `src/lib/og-card.ts`). `updated_at` moves on every write to the game row, an admin reindex included. It does not move when the uploader's display name changes. A stored card can show an older name until the game is next written.
- **Response 200:** `image/png`, 1200×630. The same tiles, the same momentum-or-VP chart and the same colours as `RecentSaveCard` on the home page, without sprite icons or the uploader's avatar.
- **Response 302:** any other query string (a stale `v`, a missing `c`, a made-up value, or the canonical pair with a third parameter added) redirects to the canonical query string for that game. A URL with a stale `v` keeps answering this way.
- **Errors:** `404 NOT_FOUND`, `429 RATE_LIMIT` (`og_card_view`, 600 reads / hr per IP; charged before the lookup, so a `404` costs one too).
- **Notes:** After a game is made private or deleted, its card can still be served from the shared cache for up to a day.

### `GET /v1/games/:id/map.png`
A picture of the game's whole map at its final turn: painted terrain, territory borders in each nation's colour, and a marker on each city.

- **Auth:** Public. Serves `is_public=1` games only; anything else is `404`.
- **Path:** `id` (21-char).
- **Query:** `v`, the game's `updated_at`, and `r`, the renderer version (`MAP_PICTURE_VERSION` in `src/lib/map-picture.ts`).
- **Response 200:** `image/png`, cropped inside the hexes' ragged outer edge so the map reaches all four sides. About 1,600 px wide; the width depends on the map's shape, and the height follows the map. The first request for a game's current `v` and `r` draws the picture and stores it in R2 under `maps/<id>.png`. Later requests serve the stored picture. A stored picture drawn for another `v` or `r` is drawn again and replaced.
- **Response 302:** any other query string redirects to the canonical query string for that game, as `card.png` does.
- **Errors:** `404` (`NOT_FOUND`, `BLOB_MISSING`, `NO_MAP`, a game whose blob has no map tiles), `429 RATE_LIMIT` (`map_picture_view`, 600 reads / hr per IP; charged before the lookup, so a `404` costs one too).
- **Notes:** The site shows the picture through the Cloudflare Images transformation `/cdn-cgi/image/format=auto/<this URL>` on its own host. Making a game private or deleting it deletes the stored picture. Nothing purges its cached copies, so after that the picture can still be served from the shared cache for up to a day, as the card can.

### `GET /v1/games/:id/tournament-link`
Whether a game is linked to a tournament match.

- **Auth:** Public.
- **Path:** `id` (21-char).
- **Response 200:** `{ link: GameTournamentLink | null }` — `link.tournament` `{ tournament_id, slug, name, status }` + `link.match` `{ match_id, phase, division, round_number, map_script, status, slot_a_id, slot_b_id, winner_slot_id, slot_a_display_name, slot_b_display_name }`; `{ link: null }` when unlinked.
- **Errors:** `429 RATE_LIMIT_TOURNAMENT_LINK` (`tournament_link_view`, 600 reads / hr per IP). A request for an unlinked game counts too.

### `GET /v1/games/:id/challenge-link`
Whether a game is a submitted run of a challenge map.

- **Auth:** Public.
- **Path:** `id` (21-char).
- **Response 200:** `{ link: { number, title, score_turn, rank } | null }`. `rank` is the run's place among every run submitted to the challenge, ordered by `score_turn` and then submission time. A runner's other runs count. The challenge leaderboard ranks each runner's best run only, so the two can differ.
- **Errors:** `429 RATE_LIMIT_CHALLENGE_LINK` (`challenge_link_view`, 600 reads / hr per IP).
- **Notes:** Every call is charged, including one for a game that is not a run.

### `GET /v1/games/:id/momentum-summary`
Where a game's momentum summary stands.

- **Auth:** Session required. The owner, or any signed-in user once `is_public=1`; anyone else on a private game → `403`.
- **Path:** `id` (21-char).
- **Response 200:** `{ status, summary? }`. `status` is the summary row's (`pending`, `done` or `failed`), or `none` when the game has no row. `summary` is present once the summary is stored, in the `momentum_summary` shape [`GET /v1/games/:id`](#get-v1gamesid) serves.
- **Errors:** `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`, `429 RATE_LIMIT_MOMENTUM_SUMMARY` (`momentum_summary_view`, 600 reads / hr per IP; charged after the session check and before the lookup).
- **Notes:** It never starts an attempt.

### `PATCH /v1/games/:id`
Update a game's visibility, collection, display name, or which player the owner was.

- **Auth:** Session + owner. Non-owner or missing game → `404` (does not distinguish).
- **Path:** `id` (21-char).
- **Body:** `GamePatchSchema` (all optional, ≥1 required) — `is_public` (boolean), `collection_id` (`number | null`, ≥1), `display_name` (`string | null`, 1–120 trimmed), `uploader_player_index` (`number | null`, ≥0; `null` = observer).
- **Response 200:** echoes only the supplied fields — `{ game_id, is_public?, collection_id?, display_name?, uploader_player_index?, user_nation?, user_won? }` (the last two are the values re-derived from the new pick).
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND` (non-owner / missing / non-owned `collection_id`), `404 BLOB_MISSING`, `400` (`INVALID_JSON`, `INVALID_BODY`, `UNKNOWN_PLAYER_INDEX`), `409` (`LINKED_TO_ACTIVE_TOURNAMENT`, `LINKED_TO_OPEN_CHALLENGE`, `HAS_SCREENSHOTS`, `UPLOADER_LOCKED_TOURNAMENT`), `429 RATE_LIMIT_USER` (`visibility_change`, 60 / hr per user, when the body sets `is_public`; `uploader_change`, 20 / hr per user, when it sets `uploader_player_index`; each counts changes that were applied).
- **Notes:** `is_public: false` is refused while the game is linked to a match in a tournament that is not `complete` (`LINKED_TO_ACTIVE_TOURNAMENT`), while it is a run on a challenge that has not closed (`LINKED_TO_OPEN_CHALLENGE`), and while it has screenshots, `in_review` ones included (`HAS_SCREENSHOTS`). `is_public: false` deletes the game's stored map picture ([`GET /v1/games/:id/map.png`](#get-v1gamesidmappng)). `uploader_player_index` must name a human seat in the stored blob's `player_roster`. It is refused for a save linked to any tournament match, complete or not (`UPLOADER_LOCKED_TOURNAMENT`), and for a run on a challenge that has not closed (`LINKED_TO_OPEN_CHALLENGE`). Duel ratings follow on the next cron rebuild.

### `DELETE /v1/games/:id`
Delete a game and its blobs.

- **Auth:** Session + owner. Missing game → `404`; non-owner → `403 FORBIDDEN`.
- **Path:** `id` (21-char).
- **Response:** `204 No Content`.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND`, `403 FORBIDDEN`, `409` (`LINKED_TO_ACTIVE_TOURNAMENT`, `LINKED_TO_OPEN_CHALLENGE`).
- **Notes:** Refused while the game is linked to any tournament whose status ≠ `complete`, and while it is a run on a challenge that has not closed. The game's screenshots and its stored map picture are deleted with it.

### `GET /v1/games/:id/screenshots`
One game's screenshots, newest first.

- **Auth:** Public. A session is optional; with one, the uploader also gets their own `in_review` screenshots.
- **Path:** `id` (21-char).
- **Response 200:** `{ screenshots: [{ screenshot_id, game_id, url, thumb_url, width, height, caption, status, featured, created_at }] }`. `url` is the stored WebP on the public image host, and `thumb_url` the one Cloudflare Images transformation of it (`/cdn-cgi/image/width=640,height=400,fit=cover/…`). Use both as given: a delete purges these two URLs and no others. `status` is `published` or `in_review`. `featured` says an admin starred the screenshot (the `star` decision on [`POST /v1/admin/screenshots/:screenshot_id/moderate`](#post-v1adminscreenshotsscreenshot_idmoderate)). The home strip shows the six most recently starred. `created_at` is the upload time as an ISO 8601 instant.
- **Errors:** `429 RATE_LIMIT_SCREENSHOT_VIEW` (`screenshot_view`, 600 reads / hr per IP, shared with `GET /v1/users/:user_id/screenshots`).
- **Notes:** A published screenshot goes to everyone, an `in_review` one to its uploader alone, and a taken-down one to nobody. Not paginated: a game holds at most 5. An unknown game id answers an empty list.

### `GET /v1/users/:user_id/screenshots`
One uploader's screenshots across all their games, newest first.

- **Auth:** Public. A session is optional; this user's `in_review` screenshots are returned only when this user is the caller.
- **Path:** `user_id` (21-char).
- **Response 200:** as `GET /v1/games/:id/screenshots`, with each row additionally carrying `game: { game_name, display_name, user_nation, total_turns }`, the game's raw title fields.
- **Errors:** `429 RATE_LIMIT_SCREENSHOT_VIEW` (`screenshot_view`, 600 reads / hr per IP, shared with `GET /v1/games/:id/screenshots`).
- **Notes:** Not paginated: an account holds at most 100. [`GET /v1/users/:user_id`](#get-v1usersuser_id)'s `has_screenshots` is true exactly when this returns a row for the same caller.

### `GET /v1/featured-screenshots`
The admin-starred screenshots, most recently starred first. A screenshot is starred with [`POST /v1/admin/screenshots/:screenshot_id/moderate`](#post-v1adminscreenshotsscreenshot_idmoderate).

- **Auth:** Public. No session is read; the response is the same for every caller.
- **Response 200:** `{ screenshots: [...] }`, at most 6, as [`GET /v1/users/:user_id/screenshots`](#get-v1usersuser_idscreenshots) (each row carries its `game`), plus `uploader: { user_id, display_name, slug, avatar_url }`. `status` is always `"published"` and `featured` always `true`. Empty when nothing is starred, and when the read fails.
- **Notes:** Ordered by star time; a re-star keeps the original time. Not rate-limited.

### `POST /v1/games/:id/screenshots`
Attach a screenshot to a public game, screened by a classifier before anything is stored.

- **Auth:** Session + owner. Non-owner or missing game → `404` (does not distinguish).
- **Path:** `id` (21-char).
- **Body:** `multipart/form-data` — `image` (the WebP the browser re-encoded: ≤ 4 MiB, ≤ 2,097,152 px, ≥ 400 px on the long edge), optional `caption` (trimmed, ≤ 200 chars; empty is stored as null).
- **Response 201:** `{ screenshot: { screenshot_id, game_id, url, thumb_url, width, height, size_bytes, caption, status, created_at } }`, with `url`, `thumb_url` and `created_at` in the form the reads return them. `status` is `published`, or `in_review` when the classifier queued it for an admin. The reads return an `in_review` screenshot to its uploader only.
- **Errors:** `401 UNAUTHORIZED`, `403 TERMS_NOT_ACCEPTED` (accept the current rules with [`POST /v1/users/me/terms`](#post-v1usersmeterms)), `404 NOT_FOUND`, `409` (`GAME_NOT_PUBLIC`, `GAME_SCREENSHOT_LIMIT` 5 per game, `ACCOUNT_SCREENSHOT_LIMIT` 100 per account; `in_review` screenshots count toward both, taken-down ones do not), `429 RATE_LIMIT_SCREENSHOT_UPLOAD` (`screenshot_upload_attempt`, 20 / hr per user; counts every request that passes the terms, ownership, visibility and cap checks, including those the image checks or the classifier then refuse), `400` (`INVALID_FORM`, `MISSING_IMAGE`, `EMPTY_IMAGE`, `INVALID_IMAGE`, `IMAGE_TOO_SMALL`, `INVALID_CAPTION`), `413 IMAGE_TOO_LARGE`, `422 SCREENSHOT_REJECTED` (carries `{ questions: string[] }`, the classifier questions that refused it), `429 RATE_LIMIT_AI_BUDGET` or `RATE_LIMIT_CLASSIFIER_DAILY` (the `ai_usage` spend limits, see [Rate limiting](#rate-limiting)), `503 CLASSIFIER_UNAVAILABLE` (the classifier or the AI ledger failed, or the answer was unreadable; nothing is stored), `500` (`R2_FAILED`, `D1_FAILED`).

### `GET /v1/dev/images/:key`
Local-only image server for screenshots and article images.

- **Auth:** Local only. `404 NOT_FOUND` unless `DEV_LOGIN` is set **and** the request is not HTTPS, the same gate as [`GET /v1/auth/dev/login`](#get-v1authdevlogin).
- **Path:** the R2 object key, optionally preceded by a thumbnail's `cdn-cgi/image/<options>/` segment. Only keys under the `screenshots/` and `articles/` prefixes.
- **Response:** the object's bytes, `Content-Type` from its R2 metadata, `Cache-Control: no-store`.
- **Errors:** `404 NOT_FOUND` (gate closed, key outside both prefixes, or no such object).
- **Notes:** A thumbnail URL gets the original bytes. The transformation options are ignored.

### `DELETE /v1/games/:id/screenshots/:screenshot_id`
Remove one of the caller's own screenshots. Permanent.

- **Auth:** Session + the screenshot's uploader. Anyone else, the wrong game, or no such screenshot → `404` (does not distinguish).
- **Path:** `id` (21-char game), `screenshot_id` (21-char).
- **Response 200:** `{ ok: true }`.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND`.
- **Notes:** Works on an `in_review` screenshot too. Both public URLs are purged from the edge cache, and a failed purge does not fail the request. A browser that already loaded the image can keep showing it for up to two hours.

### `POST /v1/games/:id/screenshots/:screenshot_id/report`
Report a screenshot to the admin moderation queue.

- **Auth:** Session.
- **Path:** `id` (21-char game), `screenshot_id` (21-char).
- **Body:** JSON `{ reason }`, one of `not_old_world`, `sexual_content`, `graphic_violence`, `real_person`, `personal_information`, `other`.
- **Response 200:** `{ ok: true }`.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND` (no such screenshot, not on that game, or hidden; does not distinguish), `409 OWN_SCREENSHOT` (the caller uploaded it), `429 RATE_LIMIT_SCREENSHOT_REPORT` (`screenshot_report`, 20 / hr per user; counts reports that were filed or corrected), `400 INVALID_BODY` / `INVALID_JSON`, `415 UNSUPPORTED_MEDIA_TYPE`.
- **Notes:** One report per reporter per screenshot. A repeat while the report is open replaces its reason. A repeat after an admin resolved it does nothing and costs no rate-limit slot. The response is the same in every case.

---

## Articles — `/v1/articles/*`

User articles (issue #401): formatted text with inline screenshots, written by any signed-in user and published publicly after an automatic text gate. Handlers in `cloud/src/articles/`; schema in migrations `0059` and `0070`.

For one release, every path with an `articles` segment, here and under `/v1/users/` and `/v1/admin/`, also answers with `guides` in its place (`cloud/src/articles/legacy-paths.ts`), with JSON keys `guide`, `guides` and `guide_id`. For the same release, a profile also carries `has_articles` as `has_guides`.

An article has two document slots. Autosave writes the **working** copy and is never classified. Publishing runs the text gate over the working copy and, if it passes, copies that text to the **published** slot. A refused publish of changes leaves the published version live. Documents are Tiptap JSON. The stored document drops every attribute the API does not use, including a link's `target`, `rel` and `class`, an image's `alt` and `title`, and a table cell's `colwidth`, `align`, `colspan` and `rowspan`.

Allowed content: paragraphs, headings (levels 2 and 3), bullet and ordered lists, blockquotes, horizontal rules, hard breaks, images and tables; bold, italic and links. A table is `table` > `tableRow` > `tableCell`, every row with the same number of cells; a cell holds paragraphs only, and its `colspan` and `rowspan` must be 1 when present. The first row is the header, by position. A link `href` must be `http` or `https`. An image `src` must be `{SCREENSHOT_BASE_URL}/articles/{article_id}/{image_id}.webp` and name an image row of that article. Limits: title ≤ 100 characters, text ≤ 30,000 characters (text nodes only), 20 images per article, 10 unpublished drafts per account, nesting ≤ 24 levels, autosave body ≤ 1 MiB.

### `POST /v1/articles`
Start a draft with an empty working copy.

- **Auth:** Session.
- **Body:** JSON `{ title? }` (trimmed, ≤ 100 characters; may be empty).
- **Response 201:** `{ article: OwnArticle }` — `{ article_id, slug: null, title, rev, updated_at, doc, published: null, has_unpublished_changes: true }`.
- **Errors:** `401 UNAUTHORIZED`, `409 ARTICLE_DRAFT_LIMIT` (10 unpublished drafts), `400 INVALID_BODY` / `INVALID_JSON`, `415 UNSUPPORTED_MEDIA_TYPE`.

### `GET /v1/articles`
The articles in the home page's Videos and articles panel.

- **Auth:** None, and no session is read.
- **Response 200:** `{ articles: [{ article_id, slug, title, image_url: string|null, first_published_at, featured, author: { user_id, display_name, slug, avatar_url } }] }`, at most 8. `image_url` is the address of the first image in the published document that belongs to the article, as stored (up to 1600 px), or null when there is none. On a D1 failure the response is `200` with an empty list and `Cache-Control: private, no-store`.
- **Notes:** Featured articles first, newest star first, then the rest by **first** publish, newest first. Republishing an article does not change its place. No rate limit applies.

### `GET /v1/articles/by-slug/:slug`
One published article, as its page renders it.

- **Auth:** None. The session is read only to tell the author apart.
- **Path:** `slug` — set at first publish from the title and never changed after.
- **Response 200:** `{ article: { article_id, slug, title, doc, published_at, first_published_at, featured, author: { user_id, display_name, slug, avatar_url } } }`, from the published slot only. `published_at` is the `v` of the article's [link-preview image](#get-v1articlesidcardpng). `featured` is whether a site admin has starred the article onto the home panel. The `200` carries `Vary: Cookie, Origin` for the author and for everyone else.
- **Errors:** `404 NOT_FOUND` (no such slug, a draft, or taken down).
- **Notes:** A taken-down or deleted article can still be served from the shared cache for up to 60 seconds.

### `GET /v1/articles/:id/card.png`
The article's link-preview image — a PNG drawing of the article's title, excerpt, author and first-publish date. The same route as [`GET /v1/games/:id/card.png`](#get-v1gamesidcardpng) for an article: the same budget, cache policy and redirect.

- **Auth:** Public. Serves published articles only; a draft, a taken-down article or an unknown id is `404`.
- **Path:** `id` (21-char).
- **Query:** `v` — the article's `published_at`, which `GET /v1/articles/by-slug/:slug` returns — and `c`, the renderer version (`OG_CARD_VERSION` in `src/lib/og-card.ts`). Every publish moves `published_at`, and a publish is the only way the title or the text can change. The author's display name moves neither, and reaches a stored card only at the next publish.
- **Response 200:** `image/png`, 1200×630. The title on up to two lines and as much of the excerpt as fits under it, each ending in an ellipsis when there is more, above a row with the author's display name, the first-publish date and the site's wordmark. No avatar (resvg makes no network requests).
- **Response 302:** any other query string redirects to the canonical one, `public, max-age=3600`, as on the game card.
- **Errors:** `404 NOT_FOUND`, `429 RATE_LIMIT`.
- **Notes:** Spends the game card's `og_card_view` bucket. Cached `public, max-age=31536000, s-maxage=86400`, so an article that is taken down or deleted keeps its stored card for up to a day. The takedown and the delete purge the article's images through the zone's purge API, which does not reach entries in the Worker's cache.

### `GET /v1/users/:user_id/articles`
One author's published articles, newest first publish first. Drafts are listed only to their author, by [`GET /v1/users/me/articles`](#get-v1usersmearticles).

- **Auth:** None, and no session is read.
- **Path:** `user_id` (21-char).
- **Response 200:** `{ articles: [{ article_id, slug, title, excerpt, first_published_at }] }` — `title` is the published slot's. `excerpt` is the first ~180 characters of the published text, without the title, top-level headings, tables or link URLs, cut at a word.
- **Notes:** Every published article is listed, with no page size. An unknown `user_id` answers `200` with an empty list. No rate limit applies.

### `GET /v1/articles/:id`
The author's own article, for the editor: the working copy and whether and when it is published.

- **Auth:** Session + author. Anyone else, no such article, or taken down → `404` (does not distinguish).
- **Response 200:** `{ article: OwnArticle }` — `{ article_id, slug, title, rev, updated_at, doc, published, has_unpublished_changes }`.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND`.

### `PATCH /v1/articles/:id`
Autosave the working copy.

- **Auth:** Session + author.
- **Body:** JSON `{ title, doc, rev }` — `rev` is the working revision the edit was made from.
- **Response 200:** `{ rev, updated_at }`.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND`, `409 STALE_DRAFT` (the working copy was saved since `rev`, from another tab or device), `400` (`INVALID_ARTICLE`, `ARTICLE_TOO_LONG`, `UNKNOWN_IMAGE`, `INVALID_BODY`, `INVALID_JSON`), `413 BODY_TOO_LARGE` (over 1 MiB, declared or read), `415 UNSUPPORTED_MEDIA_TYPE`.

### `DELETE /v1/articles/:id`
The author removes their article, published or not. Permanent.

- **Auth:** Session + author.
- **Response 200:** `{ ok: true }`.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND` (including a taken-down article).
- **Notes:** The article's images are deleted with it. Its publishes still count against the author's publish caps.

### `POST /v1/articles/:id/publish`
Run the text gate over the working copy and, if it passes, publish it.

- **Auth:** Session + author.
- **Body:** JSON `{ rev }` — the working revision the author is looking at.
- **Response 200:** `{ article: OwnArticle }`, with `slug` set and `published` filled.
- **Errors:** `401 UNAUTHORIZED`, `403 TERMS_NOT_ACCEPTED`, `404 NOT_FOUND`, `409 STALE_DRAFT`, `400` (`TITLE_REQUIRED`, `EMPTY_ARTICLE`, `INVALID_BODY`, `INVALID_JSON`), `415 UNSUPPORTED_MEDIA_TYPE`, `429 RATE_LIMIT_ARTICLE_PUBLISH` (`ARTICLE_PUBLISH_ATTEMPTS_PER_HOUR`, 20 / hr per user; counts every attempt that passes the caps, including ones the AI budget, a classifier error or the gate then refuses), `429 ARTICLE_DAILY_LIMIT` (`NEW_ARTICLES_PER_DAY`, 1 per 24 hours per user; counts first publishes that landed), `429 ARTICLE_MONTHLY_LIMIT` (`NEW_ARTICLES_PER_30_DAYS`, 5 per 30 days per user; counts first publishes that landed), `429 ARTICLE_UPDATE_LIMIT` (`ARTICLE_UPDATES_PER_DAY`, 10 per 24 hours per user; counts publishes of changes that landed), `422 ARTICLE_REJECTED` — carries `{ questions: string[] }`, the questions that tripped, and a message naming them for the author, `429 RATE_LIMIT_AI_BUDGET` or `RATE_LIMIT_CLASSIFIER_DAILY` (the `ai_usage` spend limits, see [Rate limiting](#rate-limiting)), `503 CLASSIFIER_UNAVAILABLE`.
- **Notes:** Checks run in this order: terms, body, the article and its `rev`, title and text, the caps, then the classifier. The gate reads the title, the text and every link URL. Any one failing question refuses the publish. There is no review band. A classifier error answers `503` and publishes nothing. The published copy is the working copy at `rev`. An autosave that lands during the call is not published. A first publish sets `slug` from the title (`-2`…`-5`, then a random suffix, on collision; a slug of `mine`, `edit` or `new` gets `-article` appended) and it never changes after.

### `POST /v1/articles/:id/images`
Upload an image into an article.

- **Auth:** Session + author.
- **Body:** `multipart/form-data` — `image`, the stored WebP variant game screenshots use (≤ 4 MiB, ≤ 2,097,152 px). There is no minimum size.
- **Response 201:** `{ image: { image_id, url, width, height } }`. `url` is the value an image node's `src` takes.
- **Errors:** `401 UNAUTHORIZED`, `403 TERMS_NOT_ACCEPTED`, `404 NOT_FOUND`, `409 ARTICLE_IMAGE_LIMIT` (20 per article), `429 RATE_LIMIT_ARTICLE_IMAGE_UPLOAD` (`article_image_upload_attempt`, 40 / hr per user; counts every request that passes the terms, ownership and cap checks, including those the image checks or the classifier then refuse), `400` (`INVALID_FORM`, `MISSING_IMAGE`, `EMPTY_IMAGE`, `INVALID_IMAGE`), `413 IMAGE_TOO_LARGE`, `422 ARTICLE_IMAGE_REJECTED` — carries `{ questions }`, `429 RATE_LIMIT_AI_BUDGET` or `RATE_LIMIT_CLASSIFIER_DAILY` (the `ai_usage` spend limits, see [Rate limiting](#rate-limiting)), `503 CLASSIFIER_UNAVAILABLE`, `500` (`R2_FAILED`, `D1_FAILED`).
- **Notes:** The image is screened by the screenshot classifier. Only an accepted image is stored. An image in the classifier's review band is refused with `422`. The 20-image cap counts stored images, including one the author has removed from the text. A nightly sweep deletes an image that is over a day old and that neither the working nor the published copy references, which frees its slot.

### `GET /v1/articles/:id/export`
The author's own copy of their article (issue #447): the working copy as Markdown, with its images.

- **Auth:** Session + author. Anyone else, no such article, or taken down → `404` (does not distinguish), as on [`GET /v1/articles/:id`](#get-v1articlesid).
- **Response 200:** `application/zip`, `Content-Disposition: attachment` naming `<slug>.zip` (a draft: its title's slug, or `article`), `Access-Control-Expose-Headers: Content-Disposition`. The ZIP holds `<slug>.md` and the images the working copy references as `images/<image_id>.webp`, linked from the Markdown by relative path.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND`, `429 RATE_LIMIT_ARTICLE_EXPORT` (`article_export`, 30 / hr per user).
- **Notes:** No `rev` is sent, so a tab that another tab has saved past exports the newer text. The Markdown is written by `src/lib/articles/markdown.ts`, whose header lists what Markdown cannot hold and what is written instead (a resized image is an `<img>` tag, an ordered list's marker type is dropped, empty paragraphs are dropped, a table is a GFM table). An image whose object is missing from the bucket is left out of the ZIP, and the Markdown still links it. An image read that fails after the response has started ends the body with an error. The status stays `200`.

### `POST /v1/articles/:id/report`
A signed-in viewer reports a published article.

- **Auth:** Session.
- **Body:** JSON `{ reason }`, one of `not_old_world`, `profanity`, `abuse`, `sexual_content`, `advertising`, `personal_information`, `other` (`src/lib/articles/report-reasons.ts`).
- **Response 200:** `{ ok: true }`.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND` (no such article, a draft, or taken down), `409 OWN_ARTICLE`, `429 RATE_LIMIT_ARTICLE_REPORT` (`article_report`, 20 / hr per user; counts reports that were filed or corrected), `400 INVALID_BODY` / `INVALID_JSON`, `415 UNSUPPORTED_MEDIA_TYPE`.
- **Notes:** One open report per reporter per article. A repeat while it is open corrects the reason. A repeat after an admin resolved it does nothing. The response is the same in every case.

---

## Collections — `/v1/collections`

### `GET /v1/collections`
List a user's collections + scope counts.

- **Auth:** Public (owner extras) with `?user_id`; Session required without it. A non-owner viewer gets `collections: []` and public-only `scope_counts`.
- **Query:** `user_id` (21-char, optional).
- **Response 200:** `{ collections: [{ collection_id, name, is_default, game_count }], scope_counts: { all, public, vs_ai, mp, tournament, challenge } }`. `scope_counts` holds the user's game count in each built-in scope.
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
- **Query:** `q` (trimmed, lowercased, 1–32; results only when ≥2 chars), `limit` (1–20, default 10). `q` is a literal prefix of the display name, alias or Discord username; `%` and `_` match only themselves.
- **Response 200:** `{ users: [{ user_id, discord_id, discord_username, display_name }] }` (empty when `q<2`).
- **Errors:** `401 UNAUTHORIZED`, `429 RATE_LIMIT_USER_SEARCH` (`user_search`, 60 / hr per user; counts searches whose `q` has 2+ chars), `400 VALIDATION_ERROR`.

### `GET /v1/users/public-search`
Find players by name — the "Players" group in the header search.

- **Auth:** Session (any logged-in user).
- **Query:** `q` (trimmed, lowercased, 1–32; results only when ≥2 chars), `limit` (1–20, default 10). `q` is a literal prefix of the display name, alias or slug, never of `discord_username`; `%` and `_` match only themselves.
- **Response 200:** `{ users: [{ user_id, display_name, slug: string|null, avatar_url }] }` (empty when `q<2`). A custom avatar's `avatar_url` carries the user's `discord_id` in its path.
- **Errors:** `401 UNAUTHORIZED`, `429 RATE_LIMIT_USER_SEARCH_PUBLIC` (`user_search_public`, 300 / hr per user; counts searches whose `q` has 2+ chars), `400 VALIDATION_ERROR`.
- **Notes:** Only users who made something public are returned: a profile slug, a public game, a tournament slot, or a linked video channel.

### `GET /v1/users/:user_id`
Public profile + all-time summary.

- **Auth:** Public (owner extras) — the owner's summary includes private games; others/anon see public-only.
- **Path:** `user_id` (21-char).
- **Response 200:** `{ user_id, display_name, avatar_url, slug: string|null, summary: { total_games, win_rate: number|null, favorite_nation: string|null, favorite_day_of_week: number|null }, channels: { platform, channel_url }[], tournament_participant: boolean, has_screenshots: boolean, has_articles: boolean, has_achievements: boolean }`.
  - `slug` is the user's profile URL (`/u/<slug>`), null when they have none — see [Profile slugs](#profile-slugs).
  - `summary` is all-time over every save except challenge runs. `favorite_day_of_week` is 0 (Sunday) to 6, from `save_date`.
  - `channels` are the user's linked video/stream channels.
  - `tournament_participant` is true when the user has a match attributable to them (the rule `GET /v1/users/:user_id/tournaments` uses: report-time snapshot for a decided match, live slot per side otherwise, byes excluded) **or** has cast a match.
  - `has_screenshots` is true when **this viewer** can see at least one of the user's screenshots, by the rule [`GET /v1/users/:user_id/screenshots`](#get-v1usersuser_idscreenshots) applies. An upload held for review counts for its uploader only.
  - `has_articles` is true when the user has a published article, by the rule [`GET /v1/users/:user_id/articles`](#get-v1usersuser_idarticles) applies. It does not vary by viewer.
  - `has_achievements` is true when the uploader's seat earned an achievement in a game **this viewer** can see. Which games the viewer can see follows the rule [`GET /v1/users/:user_id/achievements`](#get-v1usersuser_idachievements) applies under the `all` scope.
- **Errors:** `404 NOT_FOUND`.

### `GET /v1/users/by-slug/:slug`
The same public profile, resolved by the user's slug — what `/u/<slug>` reads.

- **Auth:** Public (owner extras) — identical to `GET /v1/users/:user_id`.
- **Path:** `slug` — 3–30 chars, `^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$`.
- **Response 200:** the same payload as `GET /v1/users/:user_id`, field for field.
- **Errors:** `404 NOT_FOUND` for an unknown slug. A slug outside the format matches no route and gets a plain `404` with no `code`.
- **Notes:** No case folding: `/u/Foo` is a 404. A slug that has been released or renamed away 404s here, or resolves to the user who holds it now.

### `GET /v1/users/:user_id/stats`
User-corpus aggregate stats bundle.

- **Auth:** Public (owner extras) — owner (`self`) corpus includes private games; visitor/anon forced to public.
- **Path:** `user_id` (21-char).
- **Query:** `scope` (default `all`): `all`, `public`, `vs_ai`, `mp`, `tournament`, `challenge`, or a numeric collection id. Any other value reads as `all`. `public` and a collection id narrow only for the owner.
- **Response 200:** `ChartBundle` — `ChartBundleCore` (meta, summary, `turnLength`, nations, win rates, starting-leader archetype/trait win rates, wonder build/timing stats, yield curves, law/tech timing…) plus the user-only fields `win_rate`, `games_with_outcome`, `summary.top_nation`/`top_archetype`, and `save_dates` (one entry per game with a save date).
- **Errors:** `400 INVALID_USER_ID`, `404 NOT_FOUND`.

### `GET /v1/users/:user_id/stats/records`
The record boards over the same corpus.

- **Auth / Path / Query:** identical to `GET /v1/users/:user_id/stats`.
- **Response 200:** `RecordsBundle` — `records` (series → board → the top ten rows, biggest first), `recordGames` (per game: `turns` and the record holders' seats, nation + the handle the save records — no other seat, and never `online_id`), `recordCounts` (how many seats each board drew on).
- **Errors:** `400 INVALID_USER_ID`, `404 NOT_FOUND`.

### `GET /v1/users/:user_id/achievements`
The achievements the user earned across their uploads — the profile "Achievements" tab.

- **Auth:** Public (owner extras) — the same corpus rule as `GET /v1/users/:user_id/stats`: the owner's includes private games, a visitor's or anonymous reader's is public games only.
- **Path:** `user_id` (21-char).
- **Query:** `scope` — as `GET /v1/users/:user_id/stats`.
- **Response 200:** `{ achievements: [{ achievement, game_count, first: { game_id, game_name, display_name, user_nation, total_turns, save_date, turn } }] }`, one entry per achievement zType, ordered by zType. `game_count` is how many in-scope games earned it; `first` is the earliest of them by `save_date` (a game with none sorts last), with the raw fields a game title is built from. `turn` is the turn the game logged the achievement, and null when the save still held it queued for delivery. Empty when nothing in scope earned one.
- **Errors:** `404 NOT_FOUND`.
- **Notes:** Only the uploader's seat counts, so an observer upload contributes nothing. "Earned" means awarded in that game, queued or delivered, which need not be a first unlock. A game parsed before `PARSER_VERSION` 2.32.0 contributes nothing until it is reparsed.

### `GET /v1/users/:user_id/videos`
The profile "Videos" tab: the user's own featured videos first, then recent uploads merged across their linked channels — newest first within each half.

- **Auth:** Public. The response is the same for every viewer.
- **Path:** `user_id` (21-char).
- **Response 200:** `{ videos: { id, title, url, thumbnail_url: string|null, published_at, platform, duration_seconds: number|null, user_id, display_name, slug: string|null, avatar_url }[] }`, capped at 24, featured entries included. `user_id` through `avatar_url` name the profile's owner. For live content, `published_at` is when the broadcast aired; a Worker with no `YOUTUBE_API_KEY` gives the VOD's publish time instead. `duration_seconds` is the runtime; see [Video runtimes](#video-runtimes) for when it is null. Empty when the user has no featured video and no linked channel with uploads.
- **Notes:** Featured entries are the snapshots stored by [`POST /v1/auth/featured-videos`](#post-v1authfeatured-videos). They stay on the tab after the video leaves its channel's feed, and their `duration_seconds` is null. A featured video that is still in the feed appears once, as the snapshot. Each channel's uploads are cached for an hour and then refreshed in the background, so a new upload can take more than an hour to appear.

### `GET /v1/users/:user_id/tournaments`
One player's tournament record: played and upcoming matches, and cast appearances.

- **Auth:** Public.
- **Path:** `user_id` (21-char).
- **Response 200:** `{ user_id, tournaments: [{ tournament_id, slug, name, status, signups_open, division_a_name, division_b_name, map_pool }], matches: TournamentMatch[], casts: (TournamentMatch & { part_id })[], slot_labels, slot_user_ids, slot_slugs, slot_avatars }`. `slot_labels`, `slot_user_ids`, `slot_slugs` and `slot_avatars` map each slot in `matches` and `casts` to its current occupant's name, account, profile slug and avatar. A pending match has null names, slugs and avatars on both sides, and these maps are what name it.
- **Errors:** `429 RATE_LIMIT_TOURNAMENT_VIEW` (`tournament_view`, 2400 reads / hr per IP).
- **Notes:** A decided match counts for the player who held the seat when it was reported. A substitute does not inherit it. A pending match, and a decided match whose side had no claimed occupant at report time, count for whoever holds that seat now. `tournaments` lists only the tournaments a returned match or cast belongs to. A setup-phase tournament never appears. Byes are excluded. The four admin-only `slot_a/b_discord_*` fields are **absent** from every match here, not null.

### `GET /v1/creator-videos`
Cross-creator home feed — the newest uploads across all users' linked channels, merged newest-first.

- **Auth:** Public.
- **Response 200:** `{ videos: { id, title, url, thumbnail_url: string|null, published_at, platform, duration_seconds: number|null, user_id, display_name, slug: string|null, avatar_url }[] }`, capped at 12. Each video carries its creator. `published_at` and `duration_seconds` mean what they do on [`GET /v1/users/:user_id/videos`](#get-v1usersuser_idvideos).
- **Notes:** Only uploads whose title contains "Old World" (case-insensitive) are included. A failed read answers `200` with an empty list.

### `GET /v1/tournament-videos`

The newest videos across every visible tournament's admin-set playlist, merged newest first.

- **Auth:** Public. Not rate-limited.
- **Response 200:** `{ videos: … }` — entries carry the same three-way uploader attribution as `GET /v1/tournaments/:id/video-archive` (linked Per-Ankh user → `user_id`/`display_name`/`slug`/`avatar_url`; unlinked YouTube channel → `uploader_name`/`uploader_url`; neither → the bare video). Empty when no visible tournament has a playlist.
- **Notes:** A tournament contributes when it is past `setup`, or in `setup` with `signups_open`. The set is the same for every caller, admins included. A video listed on two playlists appears once. At most 12 entries. Entries are not filtered by title. A failed read answers `200` with an empty list.

### Video runtimes

Every video payload carries `duration_seconds: number | null`: the runtime in seconds, or null when it isn't known.

It is null in four cases:

- **No `YOUTUBE_API_KEY`.** The free RSS feeds state no length, so every keyless path returns null for every video.
- **A broadcast still running.** The value is null, not 0.
- **A failed `videos.list` call.** One call covers up to 50 videos, and those keep their feed dates and null runtimes. Such a list is not cached. It is served only when no earlier list is cached, so the null does not persist past that one request. When an earlier list is cached, the read serves that list instead.
- **Featured videos.** `GET /v1/featured-videos`, `GET /v1/admin/featured-videos` and `GET /v1/auth/featured-videos` serve snapshots taken when a video was featured. A snapshot stores no runtime, so the value is null for every featured video. The same holds for the owner-featured entries at the front of `GET /v1/users/:user_id/videos`.

### `GET /v1/featured-videos`

The site-admin featured set (see [Site admin: featured videos](#site-admin-featured-videos--v1adminfeatured-videos)), newest video first. The writes that curate it are admin-only.

- **Auth:** Public.
- **Response 200:** `{ videos: FeaturedVideo[] }` — the same three-way uploader attribution as [`GET /v1/admin/featured-videos`](#get-v1adminfeatured-videos). Ordered by the video's own `published_at`, newest first, and capped at 12. Empty when nothing is featured.
- **Notes:** A failed read answers `200` with an empty list.

---

## Global stats — `/v1/stats`

### `GET /v1/stats`

The chart bundle over the **whole public corpus** — the same catalog `GET /v1/users/:user_id/stats` renders for one library, run across everyone's public games.

- **Auth:** Session. A `401` spends no rate-limit budget.
- **Query:** `slice` (default `duel`; `all`|`duel`|`ffa`|`single_player`), `nation` (a nation zType, e.g. `NATION_ROME`; default none) and `period` (default `all`; `all`|`12m`|`6m`). None of them is refused. An unknown slice reads as `duel`, and an unknown period as `all`. A `nation` that is not an uppercase token (`[A-Z_]`, at most 64 characters) reads as no facet, and a well-formed token that names no nation selects no games.
- **Response 200:** `ChartBundleCore`, the same shape `GET /v1/tournaments/:id/stats/games` returns. It has none of the user-only fields (`win_rate`, `games_with_outcome`, `summary.top_nation`/`top_archetype`, `save_dates`).
- **Errors:** `401 UNAUTHORIZED`, `429 RATE_LIMIT_GLOBAL_STATS` (`global_stats_view`, 600 reads / hr per IP, shared with `GET /v1/stats/records`).
- **Notes:** The record boards are **not** in this payload — they have their own endpoint below. The corpus is every public game except challenge runs. The slices are roster compositions: `duel` is exactly two players, both human, `ffa` is three or more humans, and `single_player` is exactly one human. They do not partition the corpus: a game with two humans and any AI matches none of them, so it appears only under `all`. A `nation` selection narrows twice, the games *and* the seats within them, so a Rome facet over a Rome-vs-Greece duel bands only the Roman's rows. `period` narrows the games only, by `games.save_date`: when the game was **played**, not when it was uploaded. A game with no `save_date` drops out of every window and still counts under `all`. Each selection is cached for up to 24 hours, so a newly uploaded game may not be counted yet, and a window's start can trail the clock by up to a day.

### `GET /v1/stats/records`

The record boards over the same selection.

- **Auth / Query:** identical to `GET /v1/stats`.
- **Response 200:** `RecordsBundle` — the shape `GET /v1/users/:user_id/stats/records` returns, over the public corpus.
- **Errors:** `401 UNAUTHORIZED`, `429 RATE_LIMIT_GLOBAL_STATS` (`global_stats_view`, 600 reads / hr per IP, shared with `GET /v1/stats`).

### `GET /v1/home-summary`

The bundle fields the signed-out home page's stats panel draws, over the unfaceted `duel` slice — a trimmed, public projection of the entry [`GET /v1/stats`](#get-v1stats) serves signed-in visitors by default.

- **Auth:** Public.
- **Response 200:** `{ summary: HomeStatsSummary | null }`. `summary` carries `nationWinRate`, `capitalFamilyWinRate` and `startingArchetypeWinRate`, and nothing else. The three are present together, or `summary` is `null`. It is `null` when no cached entry exists; this endpoint never builds one. Each field is the bundle's field whole, except that `startingArchetypeWinRate` keeps only rows of at least 50 games (`HOME_ARCHETYPE_MIN_GAMES`).
- **Errors:** `429 RATE_LIMIT_HOME_SUMMARY` (`home_summary_view`, 600 reads / hr per IP).

---

## Ad-hoc queries — `/v1/query`

A query builder over a fixed catalog. The client composes a typed selection from the catalog's sources, dimensions, measures and filters, and the Worker compiles it to one parameterized statement on D1. A selection can name only catalog entries: `player_name` is in the catalog, and `online_id`, `discord_id` and `email` are not. No value the caller supplies is written into the SQL text. A `game_mode` value picks one of three subqueries the catalog defines, and every other value is a bound parameter. The `mercenary_events` source has rows only for games parsed at `PARSER_VERSION` 2.35.0 or later.

### `GET /v1/query/catalog`

The vocabulary a selection may be composed from, per source.

- **Auth:** Public.
- **Response 200:** `{ sources, rosters, limits }`. Each source carries `key`, `label`, `group` (its heading in the source picker; sources sharing a `group` are contiguous in the list), and its `dimensions`, `measures` and `filters`. A dimension carries `key`, `label`, `type`, an optional `vocabulary` naming a value list, and, on an identity or `game` dimension, `key_columns`, the extra column keys its result rows carry. A measure carries `key`, `label` and `unit` (`match` | `save` | `seat` | `event`), saying what one counted or averaged thing is, and an optional `label_per_game`, its label when the selection groups by `game`. `share: true` marks a measure that takes `share` conditions, and `adds_up: true` one that takes `of_total`. A filter carries `key`, `label`, `type`, the `ops` it accepts (`in`, `not_in`, `all`, `gte`, `lte`) and an optional `vocabulary`. `limits` is `{ max_rows, default_rows, max_dimensions, max_filters, max_filter_values }`. Column expressions are never in the payload.
- **Rosters:** `rosters` is `{ [vocabulary]: [{ value, label, icon? }] }` for the two value lists only the Worker holds. `tournament` lists the tournaments with at least one completed match carrying a game, newest first. `player` lists the accounts a seat in the public corpus resolves to, with the `user_id` as `value`, the effective display name as `label` and the Discord avatar URL as `icon`, and `duel_opponent` names it too. As a `tournament` or `player` filter, every listed value selects at least one game. As a `duel_opponent` filter, an account that has played no network duel selects none. The client resolves every other vocabulary itself: a zType roster from its baked tables (`src/lib/generated/`), and `game_mode`, `turn_order` and `tournament_phase` from their fixed values (see `GET /v1/query`). A filter whose vocabulary is in neither place takes a typed token, as `player_name` and the numeric columns do.
- **Errors:** `429 RATE_LIMIT_AD_HOC_QUERY` (`ad_hoc_query_view`, 300 reads / hr per IP, shared with `GET /v1/query`).
- **Notes:** A roster whose read fails is served empty, and the response is still `200`. The two rosters fail independently.

### `GET /v1/query`

Run one composed question.

- **Auth:** Session. A `401` spends no rate-limit budget.
- **Query:** `source` (required), `measure` (required), `dim` (comma-separated catalog keys, order significant, at most 3), `share` (repeatable, a condition in the syntax `f` has, at most 8, for a share measure), `of_total` (`1` adds each row's share of the rows' total; needs a `dim` and a measure that adds up), `f` (repeatable, `key:op:v1,v2`; at most 8 filters and 20 values each, each value at most 128 characters; `gte` and `lte` take one value), `sort` (`measure_desc` default | `measure_asc` | `dimension_asc`, which needs a `dim`), `limit` (1–200, default 50).
- **Parsing is strict.** An unknown source, measure, grouping, filter or operator is a `400` naming the key, and so is a value its filter's type refuses. A repeated grouping is a `400`, and so is a repeated filter **pair** (key, operator): `f=nation:in:A&f=nation:in:B` is refused. A window on one column (`total_turns:gte` with `total_turns:lte`) and an include beside an exclude are two filters and are accepted. The same holds among `share` conditions, and a condition can repeat a pair that a filter has. A share measure with no `share` condition is a `400`, and so is a `share` condition with any other measure. `of_total` with no `dim`, or with a measure that does not add up, is a `400`. A `limit` above 200 is clamped to 200.
- **Response 200:** `{ selection, source, columns, rows, row_count, truncated, measure }`. `selection` is the canonical spelling of the question: params in a fixed order, filters and values sorted, defaults dropped. `columns` names each column's `key`, `label`, `role` (`dimension` | `measure` | `key` | `denominator` | `total_share`) and `type`; `rows` is an array of objects keyed by those column keys, with the measure under `value`. A `key` column is an id to link with: a `player`, `duel_opponent` or `game` grouping adds its `key_columns`, and `min_turns` and `max_turns` add `value_game_id`, the `game_id` of the game that holds the row's value. That game passes every filter and its length is the value. A tie goes to the latest save date, then to the highest `game_id`, and a game with no save date comes last. `value_game_id` is `null` when no game matches. A ratio measure adds a `denominator` column, `value_denominator`, with the count the percentage is taken of. `of_total` adds a `total_share` column, `value_total_share`. An answer has at most one of the two. `truncated` is `true` when `limit` left rows out, on any grouping. `measure` is the chosen measure's `{ key, label, unit }`, with `label_per_game` as the label when the selection groups by `game`.
- **Errors:** `401 UNAUTHORIZED`, `400 INVALID_QUERY` (the message names the key), `429 RATE_LIMIT_AD_HOC_QUERY` (`ad_hoc_query_view`, 300 reads / hr per IP, shared with `GET /v1/query/catalog`), `500 QUERY_FAILED`.
- **Corpus and bounds.** Every selection is an aggregate over its groupings, and no selection returns raw rows. `value_game_id` names one game per group. The corpus is every public game except challenge runs, and no selection can widen it.
- **Every measure declares its unit.** Both players uploading one save makes two rows in `games`, so a count whose unit is a match dedupes on the save's own `xml_game_id`. The `seats` and `wins` measures count (match, seat) pairs, and an `event` unit keys on the source's own grain. `win_rate` is the `wins` count over the `seats` count, times 100, on the same key.
- **Share measures.** `seat_share` is the percentage of matches played, and `match_share` the percentage of matches, that meet every `share` condition. A condition counts toward the top of the division only, and a filter narrows the top and the bottom. `seat_share` is on every source that joins a player, and `match_share` on every source. The bottom counts the seats or matches that the source has rows for: `player_family_cities` has none for a player who held no family's city at the end of the game. A match whose uploads disagree on a condition counts in the top when any upload meets it.
- **Share of the total.** `of_total=1` gives each row's measure as a percentage of the sum of the measure over all rows, including the rows `limit` left out. A count and a sum add up. An average, a minimum, a maximum and a ratio do not, and don't take it. When one counted thing is in several rows, the total counts it once per row. `seats` grouped by `law` counts a player who adopted two laws twice, so 100% is the number of (player, law) pairs.
- **An average, a sum, and a minimum or maximum whose unit is `match` run over one upload per match.** `min_turns` is an example of the third. Of the public uploads of one `xml_game_id`, the one that saw the most turns survives, and the lowest `game_id` breaks the tie. A count reads every upload, and so does a `MIN` or `MAX` with any other unit. A seat's columns follow the pick. A filter that the uploads of one match disagree on can exclude the surviving upload, and then the answer covers neither upload. For example, one of these measures narrowed by `tournament` or `tournament_phase` leaves out a tournament match whose linked upload lost the pick.
- **Game.** The `game` dimension gives one row per match, on every source. It is a grouping only, with no filter. A selection grouped by it runs over one upload per match, by the same pick, whatever its measure. Its key columns are `game_id`, and the fields a name is built from: `game_display_name` (the owner's rename), `game_name` (the save's own name, empty or `Game{N}` for a game the player never named), `game_user_nation` (the uploader's nation, or the first human player's when the uploader claimed no seat) and `game_total_turns`. `game_save_date`, the save date the site shows beside the title, is a key column too. The `game` column is the title the site shows: the rename, the save's own name, or for a game nobody named its nation and length, such as `Hatti - 131 turns`. `dimension_asc` sorts on it. Rows tied on the measure are ordered by save date, newest first, then by `game_id`.
- **Identity.** The `player` dimension keys on the account behind a seat, resolved once per seat of a match across every public upload of it. Three sources reach a human seat, highest first: the uploader's claimed seat; an `online_id` that is linked to exactly one account and that no other human seat of the same upload carries, unless that account uploaded the save and did not claim the seat; and a completed tournament match's seat mapping. The highest source that reaches a seat in any upload decides it, and two different accounts at that rank resolve the seat to nobody. `GET /v1/stats/players` resolves each upload on its own, so it can credit a seat this dimension does not. It is also a filter whose values are `user_id`s, which the `player` roster names. It differs from who uploaded the save: a seat can be credited in a match somebody else uploaded, and uploading a save without claiming a seat does not by itself credit the uploader. `player_name` is the in-save name, which is free text, so grouping on it can split one person across spellings. A seat no account resolves (an AI, or a human nobody has linked) is dropped from a question grouped on `player`, and a `player` filter excludes it by plain `IN`/`NOT IN` semantics. So a `player` grouping does not sum to the seat total, and the response does not say how many seats were left out. Every dimension except `player` and `duel_opponent` keeps its `NULL` row.
- **Duel opponent.** `duel_opponent` is a filter and a dimension on every source that offers `player`, and takes the same `user_id` values. It is the account on the other seat of the match, resolved by the rule `player` uses, so "player A, opponent B" and "player B, opponent A" count the same matches. It covers matches of two seats, both human, that some public upload records as `NETWORK` or `PLAY_BY_CLOUD`. A seat has no opponent in a hotseat or LAN duel, in a free-for-all, when the other seat resolves to no account, or when both seats resolve to one account. A seat with no account of its own keeps its opponent. A grouping on `duel_opponent` drops the seats with no opponent, and `not_in` leaves them out too.
- **`game_mode` filter.** Its values are `duel`, `ffa` and `single_player`, the roster compositions `GET /v1/stats` slices by. `in` joins several values with `OR`, and `not_in` with `AND`. Any other value is a `400`, so `f=game_mode:in:NETWORK` is refused. The `games.game_mode` column, which records how the players connected, is not in the catalog. The compositions do not partition the corpus: a game with two humans and any AI matches no value. `game_mode` is a filter only, with no grouping.
- **`tournament` and `tournament_phase` filters.** `tournament` takes a 21-char tournament id and selects the games of that tournament's completed matches, the corpus that tournament's stats bundle covers. `tournament_phase` takes `swiss` or `championship` and selects the games of every completed match played in a round of that phase. An id or a phase that names nothing selects nothing. The two compose by `AND`, so `f=tournament:in:<id>&f=tournament_phase:in:championship` is one event's playoff matches. Both take `in` only.
- **`adopted_law`, `researched_tech` and `built_wonder` filters.** They are on every source that offers `nation`, and test everything one seat did in the match, read from `law_events`, `tech_events` and `wonder_events`. `in` keeps a seat with any of the values, `not_in` one with none of them, and `all` one with every value. No other filter takes `all`. Two seats that hold one value each do not match `all`. `not_in` keeps a seat with no recorded events, except that `adopted_law` leaves out every seat of an upload with no `law_events` rows. Saves from before April 2023 have none, and neither does a game where nobody adopted a law.
- **`families` filter.** It is on every source that offers `nation`, and tests the classes of all the families a seat had. `in` keeps a seat with any of the values, and `not_in` one with none of them. A seat with no recorded families satisfies neither. The `family_class` filter of `player_family_cities` tests one row of that source instead, and it has rows only for a class that held cities at the end of the game.
- **Turn order.** `turn_order` groups a seat as `first`, `between` or `last` in the first turn played in sequence: turn 1, or the first turn after the simultaneous turns when the Simultaneous Turns setting is on. A seat is in the same row as on the stats Turn order tab. Its `NULL` row is the seats with no position: a `TURNSTYLE_SIMULTANEOUS` game, a team game with no recorded style, or a game of more than two seats whose blob predates team data. `turn_style` is the game's setup value verbatim, `NULL` for a blob with no setup bag.
- **Notes:** A `not_in` filter takes plain SQL semantics: a row whose value is `NULL` satisfies neither `IN` nor `NOT IN`, so "nation is not Rome" does not return seats with no recorded nation. The three filters over a seat's events are the exception described above.

### `POST /v1/query/ask`

Translate a question in plain language into a selection. A Workers AI model answers with either a selection or an "unsupported" reply. The selection passes the same parse `GET /v1/query` applies to a hand-built URL, and the query string this returns is a question for `GET /v1/query`.

- **Auth:** Session.
- **Body:** `{ "question": string }`, trimmed, 1 to 300 characters (`ASK_QUESTION_MAX`, `src/lib/query/limits.ts`).
- **Response 200:** `{ selection }`, the canonical query string.
- **Errors:** `401 UNAUTHORIZED`; `400` (`INVALID_JSON`, `INVALID_BODY`) and `415 UNSUPPORTED_MEDIA_TYPE` for the body; `503 ASK_DISABLED` while the off switch is set; `503 ASK_UNAVAILABLE` when the switch or the budget cannot be read, the question's reservation cannot be written, the model call fails, or a roster read fails while the selection is checked; `429 RATE_LIMIT_ASK_USER`, `RATE_LIMIT_ASK_IP` or `RATE_LIMIT_ASK_GLOBAL` (the `ai_usage` question limits: 30 / 24 hr per user, 60 / hr per IP, 300 / hr global); `429 RATE_LIMIT_ASK_BUDGET` once the month's AI budget is spent, or `RATE_LIMIT_ASK_DAILY` once Explore ask's daily ceiling is spent (the `ai_usage` spend limits, see [Rate limiting](#rate-limiting)); `422 ASK_UNSUPPORTED` with the model's reason when the catalog cannot express the question, carrying `{ suggestions: string[] }`, the canonical query strings of up to three related selections (it can be empty); `422 ASK_UNMATCHED` when both attempts failed a check, with the second failure's message. Every refusal other than the two `422`s, a failed model call and a failed roster read comes before the model is called.
- **Checks on the model's answer.** `parseSelection`, then two checks the hand-built path does not make. Every enum value must be in its vocabulary's list (`src/lib/query/vocabulary-rosters.ts`). Player and tournament names are matched against the served rosters: an exact display name first, ignoring case and extra whitespace, then a part of exactly one name. A name that matches two entries is refused. A failed check is retried once with its message; the second failure is the `422`. A suggestion gets the same checks, and one that fails is dropped with no retry. A roster read that fails while a suggestion is checked drops that suggestion, and the response is still the `422`.
- **Cache.** A question asked again on the same UTC day, with case and whitespace folded, is answered from a cache with no model call. A deploy that changes the model, the prompt, the tool or the call's settings starts new entries. A selection is stored, and so is an `unsupported` reply to the first call, with its suggestions. A failure, an `unsupported` reply after a retry, and an `unsupported` reply that lost a suggestion to a failed roster read are not. The off switch refuses a cached answer too. A cached answer is not charged, and a spent limit does not refuse it.
- **Limits.** The three question limits count questions that reached the model, one per question: a retry is part of its question, an `unsupported` reply counts, and a cached answer does not.

---

## Discord bot — `/v1/discord/interactions`

The Interactions Endpoint of the environment's Discord application. Discord posts each slash command and button click here. The bot never connects to the Gateway. The route answers only when `DISCORD_PUBLIC_KEY`, the application's public key, is set.

### `POST /v1/discord/interactions`

Answer one Discord interaction. `/per-ankh ask question:<text>` answers a stats question in the channel with the result [`GET /v1/query`](#get-v1query) gives for it. A click on a suggestion's "Show" button posts that suggestion's answer.

- **Auth:** The request signature. `X-Signature-Ed25519` must be the application's Ed25519 signature over `X-Signature-Timestamp` followed by the raw body. No session is read. The account is the `users` row whose `discord_id` is the invoking member's id.
- **Body:** A Discord interaction object. The Worker reads `type`, `token`, `guild_id`, `member.user.id`, and for a command `data.name` and `data.options`, where the first option is the subcommand and carries the question. For a click (type 3) it reads `data.custom_id` and `message.components`, the message the button is on.
- **Response 200:** A Discord interaction response. A `PING` (type 1) gets `{ type: 1 }`. A refusal before the deferred message gets `{ type: 4, data }` with the ephemeral flag, so only the invoking user sees it. An accepted `/per-ankh ask` or click gets `{ type: 5 }`, a deferred message the whole channel sees, and the Worker then edits that message through the interaction's webhook. An edit that gets a `404` is retried for a few seconds, because the answer can be ready before Discord has created the message.
- **Errors:** `404 NOT_FOUND` when `DISCORD_PUBLIC_KEY` is unset; `413 BODY_TOO_LARGE` for a body over 64 KiB, which is checked before the signature; `401 INVALID_SIGNATURE` for a missing, malformed or wrong signature; `400 INVALID_JSON` or `INVALID_BODY` for a signed body that is not a `PING`, a guild command or a guild button click. Every other refusal is a `200` carrying a message.
- **Refusals only the invoking user sees:** an interaction from a server other than `DISCORD_GUILD_ID`; a command other than `/per-ankh ask`; a Discord user with no account, who is told to sign in on the site; a question outside 1 to 300 characters; a click whose suggestion cannot be read or no longer parses; the per-account hourly limit (`discord_ask`, 30 / hr per user); the off switch (`./per-ankh admin ask off`), or a failed read of it; the `ai_usage` question limits per user and global.
- **Refusals the channel sees:** These come after the deferred message, as its edit. They are a spent AI budget, a budget that cannot be read, a question reservation that cannot be written, an unsupported question, a reply that failed its checks twice, a failed model call, a roster read that fails while the selection is checked, a failed query, an answer that takes longer than 15 seconds to build, and an answer that fails to build or send.
- **An unsupported question:** The refusal is the reason, then each suggestion as a text link to `/stats/explore?<selection>` that reads as the selection in words, with a "Show" button beside it. It is built from message components, as the answer is. A suggestion that would pass Discord's 4,000-character limit is left out. With no suggestion, the refusal is plain text.
- **A "Show" click:** The Worker reads the selection from the link beside the button, in the copy of the message Discord sends with the click. Any member with an account can click, and each click posts a new public message. The message is the answer below, with the selection in words as its heading in place of the question. A click makes no model call. It counts against the clicking account's `discord_ask` limit, and against no `ai_usage` limit or budget. The off switch does not refuse it.
- **The answer:** One message built from Discord's message components (the `IS_COMPONENTS_V2` flag). In order, it has the question as asked, a bar chart of the first 10 rows as an attached PNG, the selection in words as a block quote in small italics, and an "Open in Explore" button. The button links to `/stats/explore?<selection>` on the environment's site (the `FRONTEND_ORIGIN` var). A URL over Discord's 512-character button limit is sent as a text link. An answer with one row gets the same image without a bar. For a selection grouped by `game`, the image has a column of save dates after the labels, and the alt text and the rows sent as text have the date after the label. The image's alt text lists the rows it shows, up to Discord's 1,024 characters. When the image fails to render, the first 10 rows are sent as text. An answer with no rows has the text "No games match this question." in place of the image. The message's text is limited to Discord's 4,000 characters. The question is always sent, and the text link, the rows sent as text and the selection in words are each left out when they don't fit. Labels and number formats are the ones the Explore table uses. Every message sets `allowed_mentions` to an empty `parse` list.
- **Limits:** A question counts against the same `ai_usage` question limits and AI budgets as one asked through [`POST /v1/query/ask`](#post-v1queryask), and the two share the answer cache. The per-IP question limit does not apply, because every interaction arrives from Discord's servers, and the question's `ai_usage` row has a null `ip_address`. The row's `source` is `discord`. A row written by `POST /v1/query/ask` has `site`.
- **Notes:** No CORS headers. A `401` is recorded as an `auth_fail` security event, as on every route. Discord sends invalid signatures as routine checks.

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
- **Body:** JSON `{ slug: string }`. Trimmed and lowercased before validation, so mixed-case input claims the lowercase name; must then match `^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$` (3–30 chars) and not be reserved (`admin`, `staff`, `moderator`, `support`, `me`, `per-ankh`, `perankh`).
- **Response 200:** `{ slug }` — the normalized value as stored. Submitting the slug the caller already holds is a no-op success and does not start a cooldown.
- **Errors:** `401 UNAUTHORIZED`, `400 INVALID_SLUG` (bad format **or** reserved; the message states the rule and is safe to show verbatim), `409 SLUG_TAKEN` (another user holds it), `429 RATE_LIMIT_SLUG_RENAME` (`SLUG_RENAME_COOLDOWN_DAYS`, 7 days from the caller's last change by this endpoint or the DELETE; the message names the time left), `429 RATE_LIMIT_SLUG_CLAIM` (`slug_claim_attempt`, 15 / hr per user, shared with the DELETE; counts attempts, whether or not they change the slug), `415 UNSUPPORTED_MEDIA_TYPE`, `400 INVALID_JSON`, `400 INVALID_BODY`.
- **Notes:** A slug derived at signup or set by an operator starts no cooldown, so the caller's first change is immediate.

### `DELETE /v1/users/me/slug`
Release the caller's profile URL, leaving them on the `/users/<user_id>` permalink.

- **Auth:** Session.
- **Response:** `204 No Content` (idempotent).
- **Errors:** `401 UNAUTHORIZED`, `429 RATE_LIMIT_SLUG_CLAIM` (`slug_claim_attempt`, the same 15 / hr per user as the POST).
- **Notes:** Not subject to the rename cooldown. A release that removes a slug starts the cooldown for the next POST. The released name is immediately claimable by anyone, so an old `/u/<name>` link can resolve to a different person.

### `POST /v1/users/me/terms`
Accept the current rules text for screenshots and articles. `POST /v1/games/:id/screenshots`, `POST /v1/articles/:id/images` and `POST /v1/articles/:id/publish` refuse with `403 TERMS_NOT_ACCEPTED` until it is done.

- **Auth:** Session.
- **Body:** JSON `{ accepted: true }`.
- **Response 200:** `{ terms_accepted_at }`, an ISO instant.
- **Errors:** `401 UNAUTHORIZED`, `415 UNSUPPORTED_MEDIA_TYPE`, `400 INVALID_JSON`, `400 INVALID_BODY` (including `accepted: false`), `404 NOT_FOUND` (no `users` row behind a live session).
- **Notes:** An acceptance older than `TERMS_EFFECTIVE_AT` (`src/lib/terms/effective.ts`) does not count: the three gates refuse it, and this endpoint replaces it with now. An acceptance that covers the current rules is kept, so a repeat POST returns the original timestamp. No endpoint revokes an acceptance.

### `GET /v1/users/me/articles`
The signed-in author's articles, drafts and published, most recently edited first.

- **Auth:** Session.
- **Response 200:** `{ articles: [{ article_id, slug, title, rev, updated_at, published: { title, published_at, first_published_at } | null, has_unpublished_changes, excerpt }] }` — `title` and `rev` are the working copy's; `published` is null for a draft. `excerpt` is built as on [`GET /v1/users/:user_id/articles`](#get-v1usersuser_idarticles), from the published copy for a published article and from the working copy for a draft.
- **Errors:** `401 UNAUTHORIZED`.
- **Notes:** A taken-down article is not listed. Every other article is listed, with no page size.

### `GET /v1/users/me/latest-public-game`
The caller's newest public game, such as the one the home page's Your latest save shows.

- **Auth:** Session.
- **Response 200:** `{ latest: { game: PublicRecentGame, map_version } | null }`. `game` is the `GET /v1/games/public-recent` card shape. `map_version` is the game's `updated_at`, the `v` of [`GET /v1/games/:id/map.png`](#get-v1gamesidmappng). Challenge runs are left out, and the order is that of [`GET /v1/games/public-recent`](#get-v1gamespublic-recent). `latest` is null for a caller with no such game.
- **Errors:** `401 UNAUTHORIZED`, `429 RATE_LIMIT_GAME_LIST` (`game_list_view`, 300 reads / hr per user, shared with [`GET /v1/games/browse`](#get-v1gamesbrowse)).

_(Account settings live at [`POST /v1/auth/settings`](#post-v1authsettings).)_

---

## Tournaments — reads

All reads in this section are **Public (owner extras)** unless noted. Every per-tournament read takes either the 21-char tournament id or the slug in its identifier segment. A per-tournament read of a setup-phase tournament with signups closed answers `404 TOURNAMENT_NOT_FOUND` to everyone except its admins, the same response a missing tournament gets.

### `GET /v1/tournaments`
List tournaments.

- **Query:** `status` (`setup`|`swiss`|`championship`|`complete`), `limit` (default 20, 1–100), `offset` (default 0).
- **Response 200:** `{ tournaments: [{ tournament_id, slug, name, status, signups_open, created_at, updated_at, swiss_wins_to_advance, swiss_losses_to_eliminate, swiss_max_rounds, map_pool_size, player_count, active_round: { round_number, matches_total, matches_reported } | null, champion: { display_name, avatar_url } | null }], limit, offset }`.
- **Errors:** `429 RATE_LIMIT_TOURNAMENT_LIST` (`tournament_list_view`, 600 reads / hr per IP).
- **Notes:** `active_round` in Swiss is the highest-numbered round, across both divisions. In the championship it is the lowest round not yet fully decided, and `matches_total` is the number of matches that round will hold, including ones not yet created. Setup-phase rows appear only to their admins or when `signups_open`.

### `GET /v1/tournaments/:id/page`
The detail, the standings, the bracket and the match list of one tournament, in one read.

- **Response 200:** `{ tournament: <GET /v1/tournaments/:slug body>, standings: <GET /v1/tournaments/:id/standings body>, bracket: <GET /v1/tournaments/:id/bracket body>, matches: <GET /v1/tournaments/:id/matches body's matches, unfiltered> }`. Each part is what its own endpoint returns to the same viewer, admin-only fields included.
- **Errors:** `404 TOURNAMENT_NOT_FOUND` (missing, or setup-phase to a non-admin), `429 RATE_LIMIT_TOURNAMENT_VIEW` (`tournament_view`, 2400 reads / hr per IP).

### `GET /v1/tournaments/:slug`
Tournament detail.

- **Path:** `slug`: the tournament id or its slug.
- **Response 200:** `{ tournament_id, slug, name, description, status, division_a_name, division_b_name, swiss_wins_to_advance, swiss_losses_to_eliminate, swiss_max_rounds, map_pool, links, slot_counts: { swiss, championship, swiss_by_division: { A, B } }, signups_open, signup_question, collect_timezone, youtube_playlist_url, has_predictions, viewer_slot: { slot_id, division, swiss_seed } | null, is_viewer_admin, is_viewer_creator, owner: { display_name, avatar_url } | null, admins: [...], starts_at, completed_at, created_at, updated_at }`.
- **Errors:** `404 TOURNAMENT_NOT_FOUND` (missing, or setup-phase to a non-admin), `429 RATE_LIMIT_TOURNAMENT_VIEW` (`tournament_view`, 2400 reads / hr per IP).
- **Notes:** `viewer_slot`, `is_viewer_admin`, `is_viewer_creator` require a session (else null/false).

### `GET /v1/tournaments/:id/standings`
Swiss standings per division + combined qualifier ranking.

- **Response 200:** `{ tournament_id, divisions: { A: { name, standings: RankedStanding[] }, B: {...} }, combined_qualifier_ranking?: [...] }`. Per-row fields include `slot_id, rank, wins, losses, status, h2h, buchholz_cut1, opponents_buchholz, cumulative, division, display_name, user_id, slug, avatar_url, swiss_seed, withdrawn`. `combined_qualifier_ranking` rows also carry `auto_seed`, the bracket seed a transition without `override_ranks` would assign (null for non-qualifiers). `auto_seed` can differ from row order, because substitutes are seeded on their own games and rematch avoidance can swap seeds (see `docs/tournament-rules.md` § Swiss → championship transition). Admins additionally see `signup_answer`, `timezone`, `slot_timezone` and `discord_username` (null for public). `timezone` is the occupant's account zone, else the slot's own zone. `slot_timezone` is the slot's own zone.
- **Errors:** `404 TOURNAMENT_NOT_FOUND`, `429 RATE_LIMIT_TOURNAMENT_VIEW` (`tournament_view`, 2400 reads / hr per IP).

### `GET /v1/tournaments/:id/bracket`
Championship bracket.

- **Response 200:** `{ tournament_id, slots: [{ slot_id, championship_seed, display_name, user_id, slug, avatar_url, timezone, signup_answer }], rounds: [{ round_id, round_number, status, matches: [<serializeMatch> & { total_turns, match_index }] }] }` (championship-phase only).
- **Errors:** `404 TOURNAMENT_NOT_FOUND`, `429 RATE_LIMIT_TOURNAMENT_VIEW` (`tournament_view`, 2400 reads / hr per IP).
- **Notes:** Admin-only `slot_*_discord_username` / `slot_*_discord_id` inside matches are null for public viewers, as are each slot's `timezone` and `signup_answer`. `timezone` resolves as the occupant's account zone, then the championship slot's own zone, then the zone of the Swiss slot it was seeded from. `signup_answer` is the championship slot's own, then the Swiss slot's. A championship slot from a bracket built before migration 0065 has no Swiss slot recorded and uses its own row only. A round after the first holds only the matches whose two feeders are decided, so it can hold some of its matches or none; `match_index` (1-based) is each match's place in its round.

### `GET /v1/tournaments/:id/stats`
Competition stats (standings + caster leaderboard + player picks).

- **Response 200:** `{ standings: <public standings shape>, caster_leaderboard: [...], player_picks: [...] }`.
- **Errors:** `404 TOURNAMENT_NOT_FOUND`, `429 RATE_LIMIT_TOURNAMENT_VIEW` (`tournament_view`, 2400 reads / hr per IP).
- **Notes:** Always the public standings shape (admin-only fields null) regardless of viewer. A `caster_leaderboard` row is `{ user_id, name, display_name, avatar_url, appearances, casts: [{ match_id, scheduled_at }] }`: one appearance per sitting the caster is on whose `scheduled_at` is at or before the time of the request, so a sitting still ahead or with no time is not counted. `casts` lists those sittings oldest first, and `appearances` is its length.

### `GET /v1/tournaments/:id/stats/games`
Aggregate game/chart stats over the tournament's completed matches.

- **Response 200:** `ChartBundleCore` (same core fields as user stats, "humans" focal — every human player; no `save_dates` or the other user-only Overview fields, and no record boards — those are the endpoint below).
- **Errors:** `404 TOURNAMENT_NOT_FOUND`, `429 RATE_LIMIT_TOURNAMENT_VIEW` (`tournament_view`, 2400 reads / hr per IP).

### `GET /v1/tournaments/:id/stats/records`
The record boards over the same completed-match games as `/stats/games`.

- **Response 200:** `RecordsBundle` — the shape the user and global records endpoints return, over the tournament's games.
- **Errors:** `404 TOURNAMENT_NOT_FOUND`, `429 RATE_LIMIT_TOURNAMENT_VIEW` (`tournament_view`, 2400 reads / hr per IP).

### `GET /v1/tournaments/:id/rounds`
Round structure.

- **Response 200:** `{ tournament_id, rounds: [{ round_id, tournament_id, phase, division: "A"|"B"|null, round_number, status, generated_at, started_at, completed_at }] }`.
- **Errors:** `404 TOURNAMENT_NOT_FOUND`, `429 RATE_LIMIT_TOURNAMENT_VIEW` (`tournament_view`, 2400 reads / hr per IP).

### `GET /v1/tournaments/:id/matches`
Matches, with optional filters — the source for upcoming/scheduled games.

- **Query:** `round_id`, `phase`, `division`, `slot_id`, `status` (all optional). An unknown value returns no matches and no error.
- **Response 200:** `{ tournament_id, matches: [<serializeMatch> & { round_id, round_number, phase, division }] }`. Each match carries `status` (e.g. `pending`), `match_number`, both slots' display names/nations/avatars plus each occupant's `slot_a/b_user_id` and `slot_a/b_slug`, `map_script`, `winner_slot_id`/`game_id`/`reported_at`, and a `parts[]` array of scheduled sittings — each part `{ id, scheduled_at, casters[], streams }`, each caster `{ user_id, name, display_name, slug, avatar_url }`.
- **Errors:** `404 TOURNAMENT_NOT_FOUND`, `429 RATE_LIMIT_TOURNAMENT_VIEW` (`tournament_view`, 2400 reads / hr per IP).
- **Notes:** Admin-only discord fields are null for public viewers.

### `GET /v1/tournaments/:id/latest-game`
The game linked to the tournament's most recently reported completed match, such as the one `/games` shows for the featured tournament.

- **Path:** `id` (the tournament id or its slug).
- **Response 200:** `{ latest: { tournament: { slug, name, division_a_name, division_b_name }, match: <serializeMatch> & { round_id, round_number, phase, division }, game: PublicRecentGame, map_version } | null }`. `game` is the `GET /v1/games/public-recent` card shape. `map_version` is the game's `updated_at`, the `v` of [`GET /v1/games/:id/map.png`](#get-v1gamesidmappng). A match with no `reported_at` sorts after every match that has one. `latest` is null when no completed match links a public game.
- **Errors:** `404 TOURNAMENT_NOT_FOUND`, `429 RATE_LIMIT_TOURNAMENT_VIEW` (`tournament_view`, 2400 reads / hr per IP).

### `GET /v1/tournaments/:id/matches/:match_id`
Single match detail.

- **Path:** `id` (the tournament id or its slug), `match_id` (21-char).
- **Response 200:** `{ ...serializeMatch, round_id, round_number, phase, division, tournament_id }`.
- **Errors:** `404 MATCH_NOT_FOUND` (missing, or the match's round isn't in this tournament), `404 TOURNAMENT_NOT_FOUND`, `429 RATE_LIMIT_TOURNAMENT_VIEW` (`tournament_view`, 2400 reads / hr per IP).

### `GET /v1/tournaments/:id/video-archive`
The tournament's recorded games, grouped **match → part → angle**. A match is one game, played across one or more **parts** (its `parts[]` sittings), each of which may have been filmed from several **angles**: a caster's broadcast, or a player's own point of view. The videos come from the tournament's `youtube_playlist_url`.

- **Response 200:** `{ source: "api" | "feed" | "none", matches: ArchiveMatch[], unattributed: Video[] }`. `source` says where the videos came from. `api` is the YouTube Data API: the whole playlist up to 500 videos, with runtimes, and broadcasts dated by when they aired. When a call that adds runtimes and air dates fails, `source` is still `api`, but the videos that call covered have no runtimes and carry publish dates (see [Video runtimes](#video-runtimes)). `feed` is the playlist's RSS feed: its recent entries only, with no runtimes and dated by publish time, so every part's `seconds` is 0. `none` means no playlist is configured.
  - `ArchiveMatch` — `{ match_id, match_number, round_number, phase, division, status, slot_a_id, slot_b_id, slot_a_display_name, slot_b_display_name, slot_a_nation, slot_b_nation, winner_slot_id, map_script, total_turns, parts, gaps }`. The display names are the players at report time for a decided match, and the current seat-holders for a pending one. The nations are the ones `GET /v1/tournaments/:id/matches` returns. `gaps` counts scheduled sittings that no footage was matched to. When it is non-zero, the parts' `seconds` add up to at most the time played.
  - `parts[]` — `{ n, aired, seconds, angles }`, in the order they aired. `seconds` is the **union** of every angle's broadcast window: overlapping angles count once, and angles that follow one another add up.
  - `angles[]` — `{ video, channel, angle: "cast"|"pov", seconds: number|null, aired }`. `video` carries the same three-way uploader attribution as the cross-tournament feed. An uploader who is one of the two players is a `pov`, and one on record in `parts[].casters[]` is a `cast`. Only an uploader who is neither is classified from the title and channel name. `seconds` is null for a broadcast still running and on the `feed` path; such an angle is listed but adds nothing to its part's time.
  - `unattributed` — playlist videos no match claimed.
- **Errors:** `404 TOURNAMENT_NOT_FOUND`, `429 RATE_LIMIT_TOURNAMENT_VIEW` (`tournament_view`, 2400 reads / hr per IP).
- **Notes:** Matches sort by `match_number`. Byes are excluded, and a pending match nobody filmed is omitted. A **decided** match (complete or forfeit) with no footage is kept. A stored `parts[].streams[]` link naming a video assigns that video to its match. Otherwise the title is matched against the tournament's own roster: the two names around a "vs" when the title has one, else the one pairing its names fit, and no match when they fit more than one. Match numbers printed in titles are not used.

---

## Tournaments — lifecycle & configuration

### `POST /v1/tournaments`
Create a tournament.

- **Auth:** Session + **Beta**. Non-beta → `403 TOURNAMENT_CREATE_FORBIDDEN`.
- **Body:** `CreateTournamentSchema` — `name` (required, 1–120); optional `slug` (slug regex; derived from `name` when omitted), `description` (≤2000), `division_a_name`/`division_b_name` (1–64; default `Division A`/`Division B`), `swiss_wins_to_advance`/`swiss_losses_to_eliminate`/`swiss_max_rounds` (int 1–20; default 3/3/5; wins + losses must be ≤ max rounds + 1), `map_pool` (`MapPoolSchema`: ≤64 entries of `{ id?, script, options? }`).
- **Response 201:** `{ tournament: { tournament_id, slug, name, description, status: "setup", division_a_name, division_b_name, swiss_wins_to_advance, swiss_losses_to_eliminate, swiss_max_rounds, map_pool, slot_counts: { swiss: 0, championship: 0 }, is_viewer_admin: true, created_at, updated_at } }`.
- **Errors:** `403 TOURNAMENT_CREATE_FORBIDDEN`, `429 RATE_LIMIT_TOURNAMENT_CREATE` (`tournament_create`, 5 / hr per user), `400 SLUG_RESERVED`, `409 SLUG_TAKEN`, `400 MAP_OPTIONS_INVALID`, `400 INVALID_THRESHOLDS`, `500` (`SLUG_DERIVATION_FAILED`, `TOURNAMENT_LOAD_FAILED`), `400` (`INVALID_JSON`, `INVALID_BODY`), `415 UNSUPPORTED_MEDIA_TYPE`.
- **Notes:** The caller becomes the tournament's creator and its first admin.

### `PATCH /v1/tournaments/:id`
Edit tournament configuration.

- **Auth:** Tournament admin.
- **Path:** `id` (21-char).
- **Body:** `PatchTournamentSchema` (all optional) — `name`, `description`, `division_a_name`/`division_b_name`, `swiss_wins_to_advance`/`swiss_losses_to_eliminate`/`swiss_max_rounds`, `map_pool`, `links` (`LinksSchema`: ≤16 of `{ label, url }`), `signups_open` (boolean), `starts_at` (nullable ISO-8601), `signup_question` (nullable, ≤2000), `collect_timezone` (boolean — whether the signup form asks for an IANA zone), `youtube_playlist_url` (nullable, ≤500: a YouTube playlist or watch URL with a `list` id, or a bare playlist id). `map_pool` and `links` replace the whole stored list.
- **Response 200:** `{ tournament }` (the full row).
- **Errors:** `409 TOURNAMENT_LOCKED` (a Swiss threshold field when status ≠ setup), `409 INVALID_PHASE` (`signups_open: true` when status ≠ setup), `400 INVALID_THRESHOLDS` (the create rule, checked on the values after the patch), `400 MAP_OPTIONS_INVALID`, `409 TOURNAMENT_COMPLETE` (`map_pool` when status is complete), `409 MAP_POOL_LOCKED` (`map_pool` that removes or changes an existing entry when status ≠ setup), `500 MAP_CONFIG_INVALID`, `429 RATE_LIMIT_TOURNAMENT_ADMIN` (`tournament_admin`, 30 / hr per user), `400` (`INVALID_JSON`, `INVALID_BODY`), `415 UNSUPPORTED_MEDIA_TYPE`, plus auth codes.
- **Notes:** After setup, `map_pool` may add entries, and every existing entry must come back unchanged. Every field not named in the errors above can be edited in every status.

### `DELETE /v1/tournaments/:id`
Cancel (delete) a tournament.

- **Auth:** **Tournament creator**. Others → `403 FORBIDDEN_DELETE`.
- **Path:** `id` (21-char).
- **Response 200:** `{ deleted: true }`.
- **Errors:** `401 UNAUTHORIZED`, `404 TOURNAMENT_NOT_FOUND`, `403 FORBIDDEN_DELETE`, `409 CANNOT_DELETE_COMPLETED`.
- **Notes:** The tournament's slots, rounds, matches and admin grants are deleted with it. Uploaded games are kept. A successful delete also counts toward the caller's `tournament_admin` budget.

### `POST /v1/tournaments/:id/start`
Start the tournament (setup → swiss).

- **Auth:** Tournament admin.
- **Path:** `id` (21-char).
- **Response 201:** `{ tournament, rounds: [{ division, round_id, matches }] }`. `matches` is the round's match count, byes included.
- **Errors:** `409 INVALID_PHASE` (status ≠ setup), `409 NO_SLOTS`, `409 DIVISION_EMPTY`, `409 MAP_CONFIG_EMPTY`, `500 MAP_CONFIG_INVALID`, `429 RATE_LIMIT_TOURNAMENT_ADMIN` (`tournament_admin`, 30 / hr per user), plus auth codes.
- **Notes:** Generates Round 1 for both divisions and clears `signups_open`.

### `POST /v1/tournaments/:id/transition-championship`
Advance swiss → championship.

- **Auth:** Tournament admin.
- **Path:** `id` (21-char).
- **Body:** `TransitionChampionshipSchema` — `{ override_ranks?: string[] }`: Swiss slot ids in bracket seed order, at least 2, no repeats. When present, the list is the seed order and the automatic qualification and ranking are skipped.
- **Response 201:** `{ status: "championship", round_id, matches, qualifier_count, bracket_size, byes, seed_order: string[] }`. `matches` is round 1's match count, byes included. `byes` is how many of those are byes. `seed_order` is the Swiss slot ids of the qualifiers, seed 1 first.
- **Errors:** `409 INVALID_PHASE` (status ≠ swiss), `409 PRIOR_ROUND_PENDING_MATCHES` (a Swiss round has an unreported match), `400 INVALID_OVERRIDE` / `OVERRIDE_SLOT_NOT_IN_TOURNAMENT` / `OVERRIDE_SLOT_WRONG_PHASE`, `409 INSUFFICIENT_QUALIFIERS` (fewer than 2 qualifiers without `override_ranks`; body includes `qualifier_count` and `ranked[]`, every Swiss slot as `{ slot_id, rank, wins, losses, status, buchholz_cut1, cumulative }`), `500` (`SOURCE_SLOT_MISSING`, `MAP_CONFIG_INVALID`), `429 RATE_LIMIT_TOURNAMENT_ADMIN` (`tournament_admin`, 30 / hr per user), `400` (`INVALID_JSON`, `INVALID_BODY`), `415 UNSUPPORTED_MEDIA_TYPE`, plus auth codes.
- **Notes:** Without `override_ranks`, the qualifiers are the advanced, non-withdrawn Swiss slots, and the seed order is the standings response's `auto_seed` order (see [Swiss → championship transition](tournament-rules.md#swiss--championship-transition)). Creates championship round 1, with byes when the field is not a power of 2, and the round-2 match of any two adjacent byes.

---

## Tournaments — slots

All **Tournament admin**. All take `id` (and `slot_id`) as 21-char nanoids.

### `POST /v1/tournaments/:id/slots`
Bulk-create slots.

- **Body:** `BulkCreateSlotsSchema` — array (1–200) of `{ division: "A"|"B", discord_username (1–64, lowercased), swiss_seed?: int (1–1000), user_id?: 21-char }`.
- **Response 201:** `{ created: [{ slot_id, division, swiss_seed }] }`.
- **Errors:** `409 INVALID_PHASE` (status ≠ setup), `400 INVALID_USER_ID` (no such user, or the user has no Discord username on record), `409 DUPLICATE_USERNAME` (collision with an existing swiss slot), `400 DUPLICATE_USERNAME` (dup within the batch), `429 RATE_LIMIT_TOURNAMENT_ADMIN` (`tournament_admin`, 30 / hr per user), `400` (`INVALID_JSON`, `INVALID_BODY`), `415 UNSUPPORTED_MEDIA_TYPE`.
- **Notes:** A slot with `user_id` is linked to that account at once and takes the account's Discord username in place of the body's. A slot without one is claimed by the account with that Discord username the next time that user signs in or loads the app, unless the tournament is complete. An omitted `swiss_seed` gets the next seed after the highest in its division.

### `POST /v1/tournaments/:id/slots/reorder`
Renumber swiss seeds / reassign divisions.

- **Body:** `ReorderSlotsSchema` — `{ divisions: { A: string[], B: string[] } }` (slot ids, ≤200 each). Each array is that division's seed order, seed 1 first. A slot listed under the other division moves to it.
- **Response 200:** `{ slots: SlotRef[] }` (every swiss slot).
- **Errors:** `409 INVALID_PHASE` (status ≠ setup), `400 DUPLICATE_SLOT`, `400 INCOMPLETE_REORDER` (must list every swiss slot exactly once), `429 RATE_LIMIT_TOURNAMENT_ADMIN` (`tournament_admin`, 30 / hr per user), `400` (`INVALID_JSON`, `INVALID_BODY`), `415 UNSUPPORTED_MEDIA_TYPE`.

### `POST /v1/tournaments/:id/slots/swap`
Swap the occupants of two same-phase slots (identity moves; the seat — seed, division, match history — stays). Re-pairs the people in every pending match the seats are in.

- **Body:** `SwapSlotsSchema` — `{ slot_a_id, slot_b_id }`.
- **Response 200:** `{ slots: [SlotRow, SlotRow] }` (the two updated slots).
- **Errors:** `400 SAME_SLOT`, `404 SLOT_NOT_FOUND`, `409 PHASE_MISMATCH`, `409 SLOT_WITHDRAWN`, `409 TOURNAMENT_LOCKED` (cross-division after start), `409 SLOT_HAS_RESULTS` (either seat has a decided match, a bye included), `429 RATE_LIMIT_TOURNAMENT_ADMIN` (`tournament_admin`, 30 / hr per user), `400` (`INVALID_JSON`, `INVALID_BODY`), `415 UNSUPPORTED_MEDIA_TYPE`.
- **Notes:** The fields that move are `discord_username`, `discord_id`, `user_id`, `signup_answer`, `timezone` and `claim_banner_dismissed_at`.

### `PATCH /v1/tournaments/:id/slots/:slot_id`
Edit a slot.

- **Body:** `PatchSlotSchema` (all optional) — `discord_username` (1–64, lowercased), `division` (`A`|`B`), `swiss_seed` (int 1–1000), `user_id` (21-char), `signup_answer` (nullable, ≤2000), `timezone` (nullable IANA zone id, validated against `Intl` and stored canonicalized).
- **Response 200:** `{ slot }` (the full row).
- **Errors:** `404 SLOT_NOT_FOUND`, `409 TOURNAMENT_LOCKED` (division change when status ≠ setup), `400 INVALID_USER_ID`, `409 DUPLICATE_USERNAME` (the `user_id` account's username is on another slot of the same phase), `429 RATE_LIMIT_TOURNAMENT_ADMIN` (`tournament_admin`, 30 / hr per user), `400` (`INVALID_JSON`, `INVALID_BODY`), `415 UNSUPPORTED_MEDIA_TYPE`.
- **Notes:** With `user_id`, the slot is linked to that account at once and takes its Discord username, and the body's `discord_username` is ignored. Without `user_id`, a `discord_username` that changes the occupant clears the slot's `user_id` and `discord_id`. The new occupant then claims the slot the next time they sign in or load the app, unless the tournament is complete. A `division` change is the only edit that depends on status. Where the occupant's account has a time zone, reads of the seat's zone return the account's zone (`slotTimezone`).

### `DELETE /v1/tournaments/:id/slots/:slot_id`
Remove a slot (setup only).

- **Response:** `204 No Content`.
- **Errors:** `409 INVALID_PHASE` (status ≠ setup — use withdraw after start), `404 SLOT_NOT_FOUND`, `429 RATE_LIMIT_TOURNAMENT_ADMIN` (`tournament_admin`, 30 / hr per user).

### `POST /v1/tournaments/:id/slots/:slot_id/withdraw`
Withdraw a slot (swiss/championship).

- **Response 200:** `{ slot }` (idempotent — returns the current row if already withdrawn).
- **Errors:** `409 INVALID_PHASE` (not swiss/championship), `404 SLOT_NOT_FOUND`, `429 RATE_LIMIT_TOURNAMENT_ADMIN` (`tournament_admin`, 30 / hr per user).
- **Notes:** Forfeits the slot's pending match(es) to the opponent and may advance the round.

### `DELETE /v1/tournaments/:id/slots/:slot_id/withdraw`
Reinstate a withdrawn slot.

- **Response 200:** `{ slot }` (idempotent). No phase gate.
- **Errors:** `404 SLOT_NOT_FOUND`, `429 RATE_LIMIT_TOURNAMENT_ADMIN` (`tournament_admin`, 30 / hr per user).
- **Notes:** Takes effect from the next round generated; a prior auto-forfeit is not undone.

---

## Tournaments — matches

### `POST /v1/tournaments/:id/rounds/:round_id/matches`
Add a match to an open Swiss round (late pairing).

- **Auth:** Tournament admin.
- **Path:** `id`, `round_id` (21-char).
- **Body:** `AddRoundMatchSchema`: `{ slot_a_id, slot_b_id }` (21-char).
- **Response 201:** `{ match }`: the new pending match, with a map drawn by the round-generation rules (see [Maps](tournament-rules.md#maps)), the round's next `match_index`, the tournament's next `match_number`, and pick order to `slot_b`.
- **Errors:** `404 ROUND_NOT_FOUND`/`SLOT_NOT_FOUND`, `400 SAME_SLOT`, `409 TOURNAMENT_LOCKED` (not swiss) / `ROUND_CLOSED` / `WRONG_DIVISION` / `SLOT_WITHDRAWN` / `SLOT_INACTIVE` (already advanced or eliminated) / `ALREADY_PAIRED`, `500 MAP_CONFIG_INVALID`, `429 RATE_LIMIT_TOURNAMENT_ADMIN` (`tournament_admin`, 30 / hr per user), `400` (`INVALID_JSON`, `INVALID_BODY`), `415 UNSUPPORTED_MEDIA_TYPE`, plus auth codes.
- **Notes:** The round does not close until this match is reported. No endpoint deletes an added match.

### `PATCH /v1/tournaments/:id/matches/:match_id`
Retroactively edit a match result.

- **Auth:** Tournament admin.
- **Path:** `id`, `match_id` (21-char).
- **Body:** `PatchMatchSchema` (all optional) — `winner_slot_id` (nullable 21-char), `status` (`pending`|`complete`|`forfeit`|`bye`), `game_id` (nullable 21-char), `notes` (≤2000).
- **Response 200:** `{ match }` (the full row).
- **Errors:** `404 MATCH_NOT_FOUND`, `409 DOWNSTREAM_BLOCKED` (swiss: a later round of the division already has reported matches, or the tournament's status is `championship`; championship: the edit would change who sits in the match this one feeds, and that match is reported), `400` (`WINNER_NOT_IN_MATCH`, `SLOT_NOT_IN_TOURNAMENT`, `WINNER_REQUIRES_NON_PENDING_STATUS`, `WINNER_REQUIRED_FOR_STATUS`), `429 RATE_LIMIT_TOURNAMENT_ADMIN` (`tournament_admin`, 30 / hr per user), `400` (`INVALID_JSON`, `INVALID_BODY`), `415 UNSUPPORTED_MEDIA_TYPE`, plus auth codes.
- **Notes:** `status: "pending"` takes no winner and clears the stored one. `complete` and `forfeit` need a winner once the patch is applied. In Swiss, an edit that takes the match out of `pending` can close the round and generate the next one. In the championship, an edit that would change who sits in the pending match this one feeds deletes that match, and every edit may create the matches whose feeders are now decided, close a round, or complete the tournament (see [Match reporting & scoring](tournament-rules.md#match-reporting--scoring)).

### `PATCH /v1/tournaments/:id/matches/:match_id/map`
Reassign the map of a pending or bye match.

- **Auth:** Tournament admin.
- **Path:** `id`, `match_id` (21-char).
- **Body:** `PatchMatchMapSchema` — `{ map_pool_id?: string }` (must be in the tournament's pool; when omitted, the match is returned unchanged).
- **Response 200:** `{ match }`, with `map_pool_id` and `map_script` taken from the pool entry.
- **Errors:** `404 MATCH_NOT_FOUND`, `409 MATCH_NOT_PENDING` (status is not `pending` or `bye`, also when the match is reported while the edit runs), `500 MAP_CONFIG_INVALID`, `400 MAP_NOT_IN_POOL`, `429 RATE_LIMIT_TOURNAMENT_ADMIN` (`tournament_admin`, 30 / hr per user), `400` (`INVALID_JSON`, `INVALID_BODY`), `415 UNSUPPORTED_MEDIA_TYPE`.

### `POST /v1/tournaments/:id/matches/:match_id/map/redraw`
Draw another map for a pending match, by the same rules as round generation.

- **Auth:** Tournament admin.
- **Path:** `id`, `match_id` (21-char).
- **Body:** none.
- **Response 200:** `{ match }`.
- **Errors:** `404 MATCH_NOT_FOUND`, `409 MATCH_NOT_PENDING` (also for a bye, for a pending match with no opponent, and when the match is reported while the redraw runs), `409 NO_ALTERNATIVE_MAP` (the pool has no script other than the current one), `500 MAP_CONFIG_INVALID`, `429 RATE_LIMIT_TOURNAMENT_ADMIN` (`tournament_admin`, 30 / hr per user).
- **Notes:** The new map always has a different script. When some scripts are new to both players, it keeps the ones the round's other matches don't use, if there are any, and picks one at random. A second redraw can therefore return a different map (see [Maps](tournament-rules.md#maps)).

### `PATCH /v1/tournaments/:id/matches/:match_id/schedule`
Set a match's scheduled sittings (times, casters, streams).

- **Auth:** Tournament admin or **Match participant**. Others → `403 NOT_MATCH_PARTICIPANT`.
- **Path:** `id`, `match_id` (21-char).
- **Body:** `PatchMatchPartsSchema` — `parts` (≤30) of `{ id?, scheduled_at (ISO-8601 or null), casters (≤10) of { user_id, name } (each required, nullable; name ≤80), streams (≤20) of { url (YouTube/Twitch allowlist), label? (≤80) } }`; `expected_rev?` (int ≥ 0, the `parts_rev` the client read).
- **Response 200:** `{ match: { ...row, parts } }` (`parts` parsed, as written).
- **Errors:** `401 UNAUTHORIZED`, `404 MATCH_NOT_FOUND`, `403 NOT_MATCH_PARTICIPANT`, `429 RATE_LIMIT_TOURNAMENT_SCHEDULE` (`tournament_schedule`, 60 / hr per user, shared with the `casters/me` endpoints), `409 MATCH_NOT_PENDING` (bye), `403 NOT_TOURNAMENT_ADMIN` (participant editing a decided match), `400 INVALID_USER_ID`, `409 CONFLICT` (`parts_rev` CAS mismatch, or the match's prediction lock changed since the read), `400` (`INVALID_JSON`, `INVALID_BODY`), `415 UNSUPPORTED_MEDIA_TYPE`.
- **Notes:** `parts` replaces the whole list. Without `expected_rev`, the write is checked against the `parts_rev` this request read. A part without `id` gets a new one. A caster with `user_id` gets that account's Discord username as `name`, and a caster with neither field set is dropped. The edit sets `prediction_lock_at` to the earliest `scheduled_at`, or to null when no part has one. It leaves a lock that has already passed unchanged. Each successful edit also counts toward the caller's `tournament_admin` budget.

### `POST /v1/tournaments/:id/matches/:match_id/parts/:part_id/casters/me`
Add yourself as a caster on a match part.

- **Auth:** Session (any logged-in user who isn't a participant in the match).
- **Path:** `id`, `match_id` (21-char), `part_id` (1–40 chars).
- **Body:** `CastMatchPartSchema` — `{ role?: "streamer" | "cocaster", stream_url?: string }`. `role` defaults to streamer when the part has no other caster, else co-caster. `stream_url` (YouTube/Twitch allowlist) is saved to the account (`users.stream_url`) before the cast is applied.
- **Response:** `204 No Content`.
- **Errors:** `400 INVALID_BODY` / `INVALID_JSON`, `415 UNSUPPORTED_MEDIA_TYPE`, `401 UNAUTHORIZED`, `403 PARTICIPANT_CANNOT_CAST`, `404 MATCH_NOT_FOUND` / `PART_NOT_FOUND`, `409 MATCH_NOT_PENDING` / `TOO_MANY_CASTERS` (10 per part) / `CONFLICT` (the match changed during every retry), `429 RATE_LIMIT_TOURNAMENT_SCHEDULE` (`tournament_schedule`, 60 / hr per user, shared with the schedule endpoint).
- **Notes:** Changes only the caller's own entry, and casting again moves it to the chosen role. The entry's `name` is the caller's Discord username. Either player in the match is refused with `403 PARTICIPANT_CANNOT_CAST`. As streamer, the caller's stored stream link is added to the part's streams, unless it is already listed or the part has 20 streams. A co-caster's link is not added.

### `DELETE /v1/tournaments/:id/matches/:match_id/parts/:part_id/casters/me`
Remove yourself as a caster.

- **Auth:** Session.
- **Path:** `id`, `match_id` (21-char), `part_id` (1–40 chars).
- **Response:** `204 No Content`.
- **Errors:** `401 UNAUTHORIZED`, `403 PARTICIPANT_CANNOT_CAST`, `404 MATCH_NOT_FOUND` / `PART_NOT_FOUND`, `409 MATCH_NOT_PENDING` (bye) / `CONFLICT`, `429 RATE_LIMIT_TOURNAMENT_SCHEDULE` (`tournament_schedule`, 60 / hr per user).
- **Notes:** Allowed on decided matches too. Either player in the match is refused with `403 PARTICIPANT_CANNOT_CAST`. Also removes the caller's stored stream link from the part's streams. A caller with no entry on the part still gets `204`.

---

## Tournaments — admins

### `GET /v1/tournaments/:id/admins`
List a tournament's admins.

- **Auth:** Tournament admin.
- **Path:** `id` (21-char).
- **Response 200:** `{ admins: [{ user_id, display_name, slug: string|null, avatar_url, is_creator: boolean }] }` (ordered by grant time).
- **Errors:** `401 UNAUTHORIZED`, `403 NOT_TOURNAMENT_ADMIN` (also for a tournament id that does not exist), `429 RATE_LIMIT_TOURNAMENT_ADMIN` (`tournament_admin`, 30 / hr per user; this read is refused once the budget is spent and is not counted), `404 TOURNAMENT_NOT_FOUND`.

### `POST /v1/tournaments/:id/admins`
Grant co-admin.

- **Auth:** Tournament admin.
- **Path:** `id` (21-char).
- **Body:** `GrantAdminSchema` — `{ user_id: string }` (21-char).
- **Response 201:** `{ admin: { user_id, display_name, slug, avatar_url, is_creator } }` — the same shape the list endpoint returns.
- **Errors:** `404 USER_NOT_FOUND`, `429 RATE_LIMIT_TOURNAMENT_ADMIN` (`tournament_admin`, 30 / hr per user), `400` (`INVALID_JSON`, `INVALID_BODY`), `415 UNSUPPORTED_MEDIA_TYPE`, plus auth codes.
- **Notes:** Idempotent: granting an existing admin returns `201` with the same body.

### `DELETE /v1/tournaments/:id/admins/:user_id`
Revoke co-admin.

- **Auth:** Tournament admin.
- **Path:** `id`, `user_id` (21-char).
- **Response 200:** `{ revoked: true }`.
- **Errors:** `409 CANNOT_REMOVE_CREATOR`, `404 ADMIN_NOT_FOUND`, `429 RATE_LIMIT_TOURNAMENT_ADMIN` (`tournament_admin`, 30 / hr per user), plus auth codes.

---

## Tournaments — player self-service

All **Session**. `me` = the session user.

### `POST /v1/tournaments/:id/signup`
Sign yourself up.

- **Path:** `id` (21-char).
- **Body:** `TournamentSignupSchema` — `{ division: "A"|"B", signup_answer?: string (≤2000), timezone?: string (IANA zone id) }`. `timezone` is stored only when the tournament has `collect_timezone` set, and is dropped otherwise.
- **Response 201:** `{ slot: { slot_id, division, swiss_seed } }`.
- **Errors:** `409 SIGNUPS_CLOSED` (status ≠ setup or signups closed), `409 ALREADY_SIGNED_UP`, `404 TOURNAMENT_NOT_FOUND`, `404 USER_NOT_FOUND` (the session's account has no `users` row), `400` (`INVALID_JSON`, `INVALID_BODY`), `415 UNSUPPORTED_MEDIA_TYPE`.
- **Notes:** One Swiss slot per user. A second signup answers `409 ALREADY_SIGNED_UP`, also when the two arrive concurrently.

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
- **Response 200:** `{ opponents: [{ user_id, display_name, slug, avatar_url, discord_url, meetings, badges, map }], rated }`. `map` is `{ name, setting, url }`, a map from the community atlas' published pool. The pick skips scripts already suggested earlier on the list, unless every script has been suggested. From the rest, it takes the script with the fewest rated duels in the last 180 days. That count adds up each player's duels against anyone. It is `null` when the pool was empty, or when the atlas has since dropped that map. `name` carries the variant where the pool holds several of one script ("DOTA Jungle"), and `setting` is the size and aspect ratio ("Duel · wide"); together they identify the map. `url` links the map's atlas entry. `discord_url` is their Discord profile. `meetings` is how many rated games the pair has already played; `badges` is a subset of `active_this_week` / `new_here`; `rated` is whether the viewer has any rated multiplayer game at all.
- **Errors:** `401 UNAUTHORIZED`.
- **Notes:** The list is always the caller's own; no route returns another user's. The response carries no rating, win probability or score. The list is rebuilt nightly and ordered by when each opponent was last active, most recent first, so its order is not a ranking. An empty list is a normal answer.

### `POST /v1/users/me/tournaments/:id/dismiss-banner`
Dismiss the "claim your slot" banner.

- **Path:** `id` (21-char).
- **Response 200:** `{ dismissed: number }` (rows updated; `0` on a repeat call).
- **Errors:** `401 UNAUTHORIZED`, `404 NO_SLOT_IN_TOURNAMENT`.

---

## Tournaments — predictions

Championship predictions: any signed-in user picks the winner of each championship match before it locks, plus one champion. Scoring, locks and void picks follow `docs/tournament-rules.md` § Championship predictions. The writes take the 21-char tournament id, not the slug.

### `GET /v1/tournaments/:id/predictions`
Every championship match's pick count, the viewer's own picks, and the leaderboard.

- **Auth:** Public. Signed out, every `my_pick` is null, every `can_pick` false, and `champion.eligible_slot_ids` empty.
- **Response 200:** `{ total_rounds, round_points, champion_points, matches: PredictionMatch[], champion: { open, pick_count, split, my_pick, eligible_slot_ids }, leaderboard: PredictionLeaderboardRow[] }`. `round_points` is what a correct pick is worth in each round, round 1 first (`[1, 2, 4, 8, 16]` in a 32-seat bracket; empty before the championship has a round).
  - `PredictionMatch` — `{ match_id, round_number, points, locked, pick_count, split, my_pick: { slot_id, outcome: "open"|"locked"|"correct"|"wrong"|"void" } | null, can_pick }`. `split` (slot_id → picks) is null until the match is decided. `can_pick` is false once locked and for a player in the match.
  - `champion.split` is null until the tournament is complete; `champion.my_pick.outcome` is `"pending"|"correct"|"wrong"|"void"`.
  - `PredictionLeaderboardRow` — `{ user_id, rank, display_name, avatar_url, slug, points, correct, champion_correct }`, ranked by points, then a correct champion pick, then points from the later rounds. Rows still tied after all three share a `rank` (1, 1, 3).
- **Errors:** `404 TOURNAMENT_NOT_FOUND`, `429 RATE_LIMIT_TOURNAMENT_VIEW` (`tournament_view`, 2400 reads / hr per IP).
- **Notes:** Seats appear as `slot_id` only; `GET /v1/tournaments/:id/bracket` names them. Byes are omitted. A pick is `void` when a substitute changed either seat after it was made, or when the match was a forfeit; void picks score nothing and are left out of `pick_count` and `split`. Points follow the current match results, so an admin edit or revert shows on the next read.

### `POST /v1/tournaments/:id/matches/:match_id/prediction`
Pick the winner of a championship match, or change the pick.

- **Auth:** Session (any logged-in user who isn't a participant in the match).
- **Path:** `id`, `match_id` (both 21-char).
- **Body:** `PredictionPickSchema` — `{ slot_id }`, one of the match's two slots.
- **Response:** `204 No Content`.
- **Errors:** `400 INVALID_BODY` / `INVALID_JSON` / `SLOT_NOT_IN_MATCH`, `415 UNSUPPORTED_MEDIA_TYPE`, `401 UNAUTHORIZED`, `403 PARTICIPANT_CANNOT_PREDICT`, `404 MATCH_NOT_FOUND`, `409 NOT_PREDICTABLE` (a Swiss match or a bye) / `PREDICTION_LOCKED`, `429 RATE_LIMIT_TOURNAMENT_PREDICTION` (`tournament_prediction`, 120 writes / hr per user; only writes that commit count).
- **Notes:** A match locks at its earliest scheduled part's start, or when it is reported if it has none. A result or reschedule that lands during the request answers `409 PREDICTION_LOCKED`.

### `DELETE /v1/tournaments/:id/matches/:match_id/prediction`
Clear your pick on a match.

- **Auth:** Session.
- **Path:** `id`, `match_id` (both 21-char).
- **Response:** `204 No Content`.
- **Errors:** `401 UNAUTHORIZED`, `403 PARTICIPANT_CANNOT_PREDICT`, `404 MATCH_NOT_FOUND`, `409 NOT_PREDICTABLE` / `PREDICTION_LOCKED`, `429 RATE_LIMIT_TOURNAMENT_PREDICTION` (`tournament_prediction`, 120 writes / hr per user; only writes that commit count, a clear with no pick included).
- **Notes:** A result or reschedule that lands during the request answers `409 PREDICTION_LOCKED`. Clearing when there is no pick answers 204.

### `POST /v1/tournaments/:id/predictions/champion`
Pick the tournament champion, or change the pick.

- **Auth:** Session (anyone, players included; a player may pick themselves).
- **Body:** `PredictionPickSchema` — `{ slot_id }`, a championship slot that is neither withdrawn nor knocked out.
- **Response:** `204 No Content`.
- **Errors:** `400 INVALID_BODY` / `INVALID_JSON` / `SLOT_NOT_ELIGIBLE`, `415 UNSUPPORTED_MEDIA_TYPE`, `401 UNAUTHORIZED`, `404 TOURNAMENT_NOT_FOUND`, `409 PREDICTION_LOCKED`, `429 RATE_LIMIT_TOURNAMENT_PREDICTION` (`tournament_prediction`, 120 writes / hr per user; only writes that commit count).
- **Notes:** Open while the tournament is in `championship` and any first-round match is still unlocked; fixed after that. The first-round match that locks last can get a result or a reschedule while the request runs. The request then answers `409 PREDICTION_LOCKED`.

### `DELETE /v1/tournaments/:id/predictions/champion`
Clear your champion pick while it is still open.

- **Auth:** Session.
- **Response:** `204 No Content`.
- **Errors:** `401 UNAUTHORIZED`, `404 TOURNAMENT_NOT_FOUND`, `409 PREDICTION_LOCKED`, `429 RATE_LIMIT_TOURNAMENT_PREDICTION` (`tournament_prediction`, 120 writes / hr per user; only writes that commit count, a clear with no pick included).
- **Notes:** Answers `409 PREDICTION_LOCKED` in the same cases as the champion pick. Clearing when there is no pick answers 204.

---

## Tournament export

### `GET /v1/tournaments/:id/export`
Download standings + matches as CSVs.

- **Auth:** Session + **Tournament admin**.
- **Path:** `id` (21-char).
- **Response 200:** `application/zip` (`standings.csv` + `matches.csv`), `Content-Disposition: attachment; filename="<slug>-export.zip"`.
- **Errors:** `401 UNAUTHORIZED`, `403 NOT_TOURNAMENT_ADMIN` (also for a tournament id that does not exist), `404 TOURNAMENT_NOT_FOUND`, `429 RATE_LIMIT_TOURNAMENT_EXPORT` (`tournament_export`, 30 / hr per user).

---

## Challenge maps — `/v1/challenges/*`

A **challenge map** is a turn-1 single-player save (one human, at most one AI) uploaded by its creator with a set of objectives; anyone downloads it, plays, and uploads the run through [`POST /v1/games`](#post-v1games) with `challenge_id`. The run is scored server-side against the stored rules; the score is the turn every objective is met, lower is better. The endpoints address a challenge by its public `number`. Create assigns it as one more than the highest number in use, or 27 when there is none. The 21-char `challenge_id` is the field the run upload takes. Design: `docs/challenge-maps-design.md`.

Challenge shape — `{ challenge_id, number, title, description, status: "open" | "closed", closes_at, created_at, updated_at, creator: { user_id, display_name, avatar_url, slug }, setup, objectives, criteria, map_size_bytes, submission_count, runner_count }`, where `setup` is the `ChallengeSetup` extracted from the map (seat, nation, leader, starting traits, AI count, enabled wonders, map metadata) and `objectives` / `criteria` are the rule arrays validated by `CreateChallengeSchema`. `status` is `closed` once `closes_at` has passed. Timestamps are ISO 8601 UTC.

### `GET /v1/challenges`
List challenges, newest number first.

- **Auth:** Public.
- **Query:** `status` — `open`, `closed`, or `all` (default; anything else reads as `all`).
- **Response 200:** `{ challenges: [{ …challenge, best: LeaderboardEntry | null }] }`, at most 200. `best` is the top of the leaderboard; its `earliest_turn` is always `null` here.
- **Errors:** `429 RATE_LIMIT_CHALLENGE_VIEW` (`challenge_view`, 600 reads / hr per IP, shared with `GET /v1/challenges/:number`).

### `POST /v1/challenges`
Create a challenge from a turn-1 save.

- **Auth:** Session.
- **Body:** `multipart/form-data` — `meta` (JSON, `CreateChallengeSchema`: `title` 1–120 after trimming, `description` ≤4000, `duration_days` 1–365 (default 30), `objectives` 1–20, `criteria` ≤10 with each kind at most once), `data` (gzipped `FullGameData` JSON, ≤10 MB compressed and ≤50 MB decompressed), `save` (the map ZIP, ≤50 MB).
- **Response 201:** `{ challenge }`.
- **Errors:** `400` (`INVALID_FORM`, `MISSING_META`, `MISSING_DATA`, `MISSING_SAVE`, `INVALID_JSON`, `INVALID_META`, `EMPTY_PAYLOAD`, `INVALID_BLOB`, `STALE_PARSER`, `INVALID_MAP` — carries `{ problems: string[] }`), `401 UNAUTHORIZED`, `413` (`BLOB_TOO_LARGE`, `ZIP_TOO_LARGE`, `DECOMPRESSED_TOO_LARGE`, also returned when `data` is not valid gzip), `429 RATE_LIMIT_CHALLENGE_CREATE` (`challenge_create`, 5 / hr per user, counted per challenge created), `500` (`R2_FAILED`, `D1_FAILED`).
- **Notes:** A blob parsed before `CHALLENGE_MIN_PARSER_VERSION` is refused (`STALE_PARSER`), the same floor as a run upload. `INVALID_MAP` lists every problem with the save: not on turn 1, not exactly one human seat, more than one AI, or already over. `setup` is extracted from `data`.

### `GET /v1/challenges/:number`
One challenge with its leaderboard.

- **Auth:** Public (owner extras).
- **Path:** `number` (1–6 digits).
- **Response 200:** `{ challenge, leaderboard: LeaderboardEntry[], viewer: { can_manage, runs: LeaderboardEntry[] } | null }` — `leaderboard` is the best run per user ranked by `score_turn` then `submitted_at`; `LeaderboardEntry` = `{ rank, submission_id, game_id, game_name, score_turn, earliest_turn, submitted_at, user: { user_id, display_name, avatar_url, slug } }`. `viewer` is `null` anonymously; `can_manage` is true for the creator and for a site admin. `runs` is every run the viewer submitted, best first, each with `rank` 0.
- **Errors:** `404 NOT_FOUND`, `429 RATE_LIMIT_CHALLENGE_VIEW` (`challenge_view`, 600 reads / hr per IP, shared with `GET /v1/challenges`).

### `PATCH /v1/challenges/:number`
Edit a challenge.

- **Auth:** Session + creator (or site admin). Non-creator or missing challenge → `404` (does not distinguish).
- **Body:** `PatchChallengeSchema` — any subset of the create `meta` fields, ≥1 required. `duration_days` sets `closes_at` to `created_at` plus that many days, and is refused on a closed challenge (`409 CHALLENGE_CLOSED`).
- **Response 200:** `{ challenge }`.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND`, `400` (`INVALID_JSON`, `INVALID_BODY`), `415 UNSUPPORTED_MEDIA_TYPE`, `409` (`CHALLENGE_RULES_LOCKED`, `CHALLENGE_CLOSED`).
- **Notes:** `objectives` and `criteria` are refused once a run has been submitted (`409 CHALLENGE_RULES_LOCKED`). Title and description stay editable.

### `DELETE /v1/challenges/:number`
Delete a challenge, its submissions, and its map.

- **Auth:** Session + creator (or site admin); `404` otherwise. The creator only while no run has been submitted; an admin always.
- **Response 200:** `{ deleted: true }`.
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND`, `409 CHALLENGE_HAS_RUNS`.
- **Notes:** Submission rows go with the challenge; the runs themselves stay in their owners' libraries (still public, still in their `Challenge #N` collection).

### `GET /v1/challenges/:number/map`
Download the map ZIP.

- **Auth:** Session.
- **Response 200:** `application/zip` with the `Email` attribute of every `<Player>` blanked, for every downloader including the creator; `Content-Disposition: attachment; filename="Challenge N title.zip"` (via `buildSaveFilename`).
- **Errors:** `401 UNAUTHORIZED`, `404 NOT_FOUND`, `429` (`RATE_LIMIT_USER` / `RATE_LIMIT_IP`; `download`, 50 / hr per user and 100 / hr per IP), `500 SAVE_UNREADABLE` (a stored map the blanking cannot read).
- **Notes:** A map download and a save download draw on the same `download` budget. A `500 SAVE_UNREADABLE` counts against it too.

---

## Site admin: games — `/v1/admin/games/*`

All **Site admin** (`ADMIN_DISCORD_ID`). Non-admins receive `404 NOT_FOUND`.

### `GET /v1/admin/games/out-of-date`
Games across all users whose `parser_version` differs from a target.

- **Query:** `version` (required); optional section filters, see below.
- **Response 200:** `AdminGameListResponse`: `{ games: AdminGameListItem[] }`, newest upload first. Each game has the `GameListItem` fields except `map_class`, plus `user_id` and `owner_display_name`.
- **Errors:** `404 NOT_FOUND`, `400 INVALID_QUERY`.

### `GET /v1/admin/games/all`
All game ids and names.

- **Query:** optional section filters, see below.
- **Response 200:** `AdminGameIdListResponse`: `{ games: [{ game_id, game_name }] }`, newest upload first. `game_name` is the owner's display name for the game when set, else the save's own name.
- **Errors:** `404 NOT_FOUND`, `400 INVALID_QUERY`.

**Section filters** (both list endpoints, all optional, AND-composed):

| Param | Value | Selects |
| --- | --- | --- |
| `user_id` | 21-char id | games owned by that user |
| `tournament_id` | 21-char id | games linked to that tournament's `status='complete'` matches |
| `from` | `YYYY-MM-DD` | games uploaded on or after that day |
| `to` | `YYYY-MM-DD` | games uploaded on or before that day |

`from`/`to` bound `games.created_at`, in UTC. Empty values are treated as absent. A malformed value is `400 INVALID_QUERY`.

### `POST /v1/admin/games/:id/reindex`
Rebuild a game's D1 pivot tables from its stored blob.

- **Path:** `id` (21-char).
- **Auth:** a logged-in site admin, or `Authorization: Bearer <ADMIN_CLI_TOKEN>` when the session is missing or is not a site admin's. The token works the same way it does on [`reparse-upload`](#post-v1admingamesuser_idreparse-upload).
- **Response 200:** `{ reindexed: true }`.
- **Errors:** `404 NOT_FOUND` (neither credential satisfied, or no such game) / `BLOB_MISSING`, `500 REINDEX_FAILED`.
- **Notes:** Nothing is re-parsed, and the stored blob and ZIP are untouched. On the `games` row it writes only `updated_at` and `turn_style`.

### `GET /v1/admin/games/:id/download`
Download any game's raw ZIP (admin).

- **Path:** `id` (21-char).
- **Response 200:** `application/zip` stream.
- **Errors:** `404 NOT_FOUND` / `BLOB_MISSING`.
- **Notes:** Serves the stored bytes of any game, public or private, `online_id` and `Email` included. Not rate-limited.

### `POST /v1/admin/games/:user_id/reparse-upload`
Re-import a save into a target user's library (admin).

- **Path:** `user_id` (21-char), the library owner the upload runs as.
- **Auth:** a logged-in site admin, or `Authorization: Bearer <ADMIN_CLI_TOKEN>` when the session is missing or is not a site admin's. The token is accepted only here and on [`reindex`](#post-v1admingamesidreindex); any other `/v1/admin/*` route answers it with `404`. With `ADMIN_CLI_TOKEN` unset, only the session works. The session is tried first.
- **Body:** same `multipart/form-data` as [`POST /v1/games`](#post-v1games); `tournament_match_id` and `challenge_id` are refused.
- **Response:** `UploadGameResponse`, the same shapes as `POST /v1/games`.
- **Errors:** `404 NOT_FOUND` (neither credential satisfied), `400 INVALID_FORM` (a well-formed `tournament_match_id` or `challenge_id` supplied), `400 INVALID_TOURNAMENT_MATCH_ID` / `INVALID_CHALLENGE_ID` (a malformed one supplied), plus the other `POST /v1/games` errors, except its `401`, its `429`s, and the codes that check the match or challenge an upload names.
- **Notes:** Runs as the target user. It skips the upload rate limits and does not count toward the user's. A save that is not a completed game cannot be reparsed here: `challenge_id` is refused, and without it the `game_over` check refuses the save (`400 NOT_COMPLETED`).

---

## Site admin: featured videos — `/v1/admin/featured-videos*`

All **Site admin**. Non-admins get `404 NOT_FOUND`.

The curated set of videos an admin has starred. Each row stores a snapshot of the video's fields. A linked uploader's `display_name`, `slug` and `avatar_url` are read live, so a rename shows; `uploader_name` and `uploader_url` name an unlinked YouTube channel.

Writes are admin-only; the set itself is public — see [`GET /v1/featured-videos`](#get-v1featured-videos).

### `GET /v1/admin/featured-videos`
The whole featured set, newest video first (`published_at DESC`). Uncapped.

- **Response 200:** `{ videos: FeaturedVideo[] }`, each `{ id, title, url, thumbnail_url: string|null, published_at, platform, duration_seconds: null }` plus one of three uploader attributions: `user_id, display_name, slug, avatar_url` (a linked Per-Ankh user), `uploader_name, uploader_url` (an unlinked YouTube channel), or nothing at all.
- **Errors:** `404 NOT_FOUND`.

### `POST /v1/admin/featured-videos`
Feature a video, by snapshot.

- **Body:** JSON `{ platform, video_id, url, title, published_at }` plus optional `thumbnail_url`, `user_id`, `uploader_name`, `uploader_url` (each defaulting to null). `platform` must have a registered provider (`youtube`); `video_id` ≤64 chars; `title` ≤500; `published_at` ≤40; `user_id` a 21-char id; `uploader_name` ≤200; `url`, `thumbnail_url` and `uploader_url` must be http(s) URLs of ≤500 chars.
- **Response 200:** `{ ok: true }`.
- **Errors:** `404 NOT_FOUND`, `400 INVALID_BODY` / `INVALID_JSON`, `415 UNSUPPORTED_MEDIA_TYPE`.
- **Notes:** Re-featuring a video already in the set replaces its whole row, so an omitted optional field is cleared.

### `DELETE /v1/admin/featured-videos/:platform/:video_id`
Unfeature.

- **Path:** `platform` (lowercase), `video_id` (≤64 chars of `[A-Za-z0-9_-]`).
- **Response 200:** `{ ok: true }`.
- **Errors:** `404 NOT_FOUND` (non-admin only).
- **Notes:** Idempotent: deleting a video that is not featured still succeeds.

## Site admin: screenshot moderation — `/v1/admin/screenshots*`

All **Site admin** (`ADMIN_DISCORD_ID`). Non-admins receive `404 NOT_FOUND`.

A screenshot's `status` is `published`, `in_review` or `hidden`:

| status | meaning |
| --- | --- |
| `in_review` | The classifier queued it, and it was never published. `approve` publishes it. It is returned to its uploader only, counts toward the screenshot caps, and keeps its game from being made private (`HAS_SCREENSHOTS`). |
| `hidden` | An admin took it down. The image is deleted and both URLs purged. It is returned to nobody, counts toward neither the caps nor `HAS_SCREENSHOTS`, and cannot be approved. A takedown cannot be undone. |

### `GET /v1/admin/screenshots`
The screenshots that need a moderation decision, and the starred set on the home page.

- **Auth:** Session + **site admin**.
- **Response 200:** `{ queue: ModerationScreenshot[], featured: ModerationScreenshot[] }`, each row `{ screenshot_id, game_id, url, thumb_url, width, height, caption, created_at, status: "published"|"in_review"|"hidden", featured_at, uploader: { user_id, display_name, slug }, game: { game_name, display_name, user_nation, total_turns }, clef: { is_old_world, contains_nsfw, contains_gore, is_a_photograph, game_screenshot_confidence, tripped: string[] }, reports: [{ reason, created_at, reporter: { user_id, display_name, slug } }] }`. `queue` holds the `in_review` screenshots and every screenshot with an open report, oldest first. `featured` holds the starred screenshots, most recently starred first. A starred published screenshot with an open report is in both lists, and a taken-down one is in neither. `reports` lists the row's open reports. `clef` holds the classifier's answers stored at upload. `tripped` names the questions that decide the row's verdict under the current bands. When the bands would now reject the row, those are the questions past their reject level. Otherwise they are the questions past their review level. It is empty when the current bands would accept the row, so an empty `tripped` on an `in_review` row means a band has moved since the upload.
- **Errors:** `404 NOT_FOUND`.
- **Notes:** Not paginated and not rate-limited.

### `POST /v1/admin/screenshots/:screenshot_id/moderate`
One decision on one screenshot.

- **Auth:** Session + **site admin**.
- **Path:** `screenshot_id` (21-char).
- **Body:** JSON `{ action }`, one of `takedown`, `approve`, `star`, `unstar`, `resolve_reports`.
- **Response 200:** `{ ok: true }`.
- **Errors:** `404 NOT_FOUND` (non-admin, or no such screenshot), `409 OBJECT_REMOVED` (`approve` on a taken-down screenshot), `409 SCREENSHOT_HIDDEN` (`star` on an `in_review` or taken-down screenshot), `400 INVALID_BODY` / `INVALID_JSON`, `415 UNSUPPORTED_MEDIA_TYPE`.
- **Notes:**
  - **`takedown`** hides the screenshot for good. It deletes the image, purges both public URLs, clears the star, and resolves every open report. Repeating it runs the delete and the purge again.
  - **`approve`** publishes what the classifier queued, and is refused on a taken-down row.
  - **`star`/`unstar`** add or remove the screenshot's star. The home strip shows the six most recently starred screenshots. A re-star keeps the original star time.
  - **`resolve_reports`** means the reports were read and the image stays up.

## Site admin: article moderation — `/v1/admin/articles*`

All **Site admin**. Non-admins receive `404 NOT_FOUND`.

### `GET /v1/admin/articles`
The articles with an open report, and the featured articles.

- **Auth:** Session + **site admin**.
- **Response 200:** `{ queue: ModerationArticle[], featured: ModerationArticle[] }`, each row `{ article_id, slug, title, published_at, first_published_at, featured, author: { user_id, display_name, slug }, reports: [{ reason, created_at, reporter: { user_id, display_name, slug } }] }`.
- **Errors:** `404 NOT_FOUND`.
- **Notes:** `queue` is published articles with an open report, oldest report first; `featured` is the home panel's featured set, newest star first. A featured article with an open report is in both. `reports` lists an article's open reports, oldest first.

### `POST /v1/admin/articles/:id/moderate`
One decision on one article.

- **Auth:** Session + **site admin**.
- **Body:** JSON `{ action }`, one of `takedown`, `star`, `unstar`, `resolve_reports`.
- **Response 200:** `{ ok: true }`.
- **Errors:** `404 NOT_FOUND` (non-admin, or no such article), `409 ARTICLE_NOT_PUBLISHED` (`star` on a draft or a taken-down article), `400 INVALID_BODY` / `INVALID_JSON`, `415 UNSUPPORTED_MEDIA_TYPE`.
- **Notes:**
  - **`takedown`** removes the article from every read, its author's included. It clears the star, deletes the article's images and purges them from the cache, and resolves the open reports. It is not reversible. Repeating it deletes and purges the images again.
  - **`star`** adds a published article to the home panel's featured articles. Starring an article that is already starred does not change its place. **`unstar`** removes the article from the featured articles.
  - **`resolve_reports`** resolves the open reports and leaves the article up.

## Site admin: ratings — `/v1/admin/ratings/rebuild`

All **Site admin**.

### `POST /v1/admin/ratings/rebuild`
Rebuild the rating cache and every player's suggested-opponent list now, instead of waiting for the nightly cron.

- **Auth:** Session + **site admin**.
- **Response 200:** `{ users, ratable_duels, recommended, stats }` — how many players were rated, how many duels the model could reconstruct, how many ended up with a list, and the extraction diagnostics (`tournament`, `casual`, `deduped`, `casual_games_scanned`, `unresolved_opponent`, `ambiguous_online_id`).
- **Errors:** `404 NOT_FOUND` (non-admin), `500 REBUILD_FAILED`.
- **Notes:** Idempotent, and replaces every list. Takes no body.

## Site admin: health — `/v1/admin/health`

All **Site admin**.

### `GET /v1/admin/health`
The admin Health tab: 5xx responses by route and refused downloads by game or challenge, each counted over the last 24 hours and the last 7 days.

- **Auth:** Session + **site admin**.
- **Response 200:** `{ server_errors: [{ route, status, error_code, last_24h, last_7d, recent: [{ ts, request_id, path }] }], refused_downloads: [{ game_id, challenge_id, game: { display_name, game_name, user_nation, total_turns } | null, challenge: { number, title } | null, refused, last_24h, last_7d }] }`, each list ordered by `last_7d`, highest first.
- **Errors:** `404 NOT_FOUND` (non-admin).
- **Notes:**
  - `server_errors` counts every response with a 5xx status. `error_code` is the `code` the response carried. It is `null` for an unhandled exception, and for responses from before codes were recorded. `recent` is the row's latest 5 failures, newest first. `request_id` matches the response's `X-Request-Id` and the log lines in Workers Logs. `path` is the path requested, cut to 128 characters and without the query string. It is `null` for responses from before paths were recorded.
  - `refused_downloads` counts the save and challenge map downloads refused because the stored ZIP could not be read. A `429` or `404` is not counted. A save download sets `game_id`; a challenge map download sets `challenge_id`. `refused` is the refusal's code, such as `SAVE_UNREADABLE`. `game` and `challenge` are the row as it stands now, and `null` once it has been deleted.
  - Neither top-level list is capped.

---

## Diagnostics

### `POST /v1/csp-report`
Receive CSP violation reports from browsers.

- **Auth:** Public.
- **Body:** raw text, max 64 KB: a legacy `application/csp-report` object (`{ "csp-report": {…} }`) or a Reporting-API `application/reports+json` array. The `Content-Type` header is not checked.
- **Response:** `204 No Content` (also for empty/unknown/zero-violation bodies).
- **Errors:** `413` (> 64 KB), `400` (unreadable / invalid JSON). Neither has a body.
- **Notes:** No CORS headers on the response itself.
