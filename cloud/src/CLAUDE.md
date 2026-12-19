# Cloud Worker (`cloud/src/`)

The Cloudflare Worker API. Handlers here, validation via Valibot in `cloud/src/schemas/`. Routing is hand-rolled (URL pattern matching) — **no router library**; follow the existing dispatch, don't add one.

## Fit before you write (worker-side)

The friction on past contributions was consistency, not correctness. Before adding code here:

- **Reuse the existing idiom.** Grep for a handler, validation schema, or SQL helper that already does what you need. Don't introduce a second way to route, validate, or serialize.
- **DRY the SQL.** Repeated fragments drift. A `MAX(match_number)+1`-style subquery copy-pasted into several insert sites will silently diverge (one site drops a guard the others have). Extract it once.
- **Guards apply to every writer/reader of a shared field.** If a CAS/`_rev` conditional-write guard protects a field, *every* path that writes it must participate — a new admin/participant endpoint is the one unguarded writer that erases concurrent edits. Likewise, if a rate-limit budget exists, every reader that consumes it must also *record* to it, or the limit is a no-op on that path.
- **Typed return contracts must match what's actually serialized.** Don't declare a handler returns `TournamentMatch` while it returns an un-serialized DB row — return `serializeMatch(...)` output or narrow the declared type.
- **Wire new things into every registration point a sibling uses** — the seed planner/CLI, all call sites, not just the primary path.

## Generated files

`cloud/src/generated/*`, `cloud/src/momentum.ts`, `cloud/src/momentum-swings.ts` and `cloud/src/momentum-rows.ts` are written by `scripts/bake-*.ts` — never edit them by hand. The three `momentum*.ts` files mirror their namesakes under `src/lib/game-detail/` (the scorer, the swing selector and the panel's turn summary rows); edit those and regenerate with `npm run bake:momentum -- --mirror-only` (a regeneration test fails on drift).

## Link-preview card (`cloud/src/og-card/`)

`GET /v1/games/:id/card.png` renders the home feed's `RecentSaveCard` for one game, as SVG, and rasterizes it with resvg-wasm. Four things about it are not visible from the code:

- **It is a second implementation of the component and will drift from it.** A tile added to `src/lib/RecentSaveCard.svelte` does not reach the embed until it is added to `card-svg.ts` too. That is the price of not running headless Chromium per game — the component's sparkline is ECharts on a canvas inside an `$effect`, so its server-rendered HTML is an empty div. Issue #363 carries the full argument.
- **resvg makes no network requests.** A remote `<image href>` is silently skipped and only data URIs resolve, which is why the card has neither the per-tile sprite icons (gitignored pinacotheca output) nor the uploader's avatar (a `cdn.discordapp.com` URL). Adding either means baking it to a data URI first.
- **Fonts are bytes, and variable fonts do not work.** resvg renders a variable face at its default instance whatever `font-weight` the SVG asks for, so the two weights are two static faces baked by `npm run bake:card-fonts` into `generated/card-fonts.ts`. A codepoint neither covers draws nothing — `loadSystemFonts` is false and there is no fallback face in a Worker.
- **The `.wasm` module import only resolves under workerd.** Vitest's Node pool cannot, so the unit project aliases it to a stub (`cloud/test/helpers/wasm-stub.ts`) and the rasterizer is exercised only in `cloud/test/integration/games/og-card.test.ts`. A unit test that reaches `raster.ts` will fail at `initWasm`, by design.

The card's URL carries two cache-key segments, and neither is decoration. `v` is `games.updated_at`, which is why **every writer of a game row bumps it — the admin reindex included**, even though a reindex touches only derived data: it is the operation that backfills `vp_series`/`momentum_series`, so it is the one most likely to change what the card draws. `c` is `OG_CARD_VERSION` (`src/lib/og-card.ts`), the renderer's own version, because a deploy of a changed `card-svg.ts` moves `updated_at` for nobody and purges no edge entry — bump it whenever the card's look changes.

Two consequences of that key. It covers the game row and the renderer and nothing else, so the uploader's display name — refreshed in `users` on every Discord login — reaches an already-stored card only when the game is next written; that staleness is accepted, because the alternative is bumping every one of a user's games on each login. And because the key is a public URL rather than an internal one (unlike `cacheKey` in `blob-cache.ts`), a superseded pair is still fetched by embeds already in chat history: the handler answers those with a 302 to the canonical URL rather than a 404 or a fresh render, which is also what keeps the scraper-UA rate-limit exemption from being an unmetered render loop. That check compares the whole query string, not the two parameters read out of it — the edge keys on the string, so `?v=…&c=1&x=1` carries the canonical pair and is still its own entry and its own render.

**The edge TTL is a removal bound, not a tuning knob.** A card is stored `s-maxage=86400` and a day is deliberate: nothing purges the card when a game is made private or deleted, so that day is how long a withdrawn card carries on being served. A purge could not close it either — every `updated_at` a game has held was its own canonical URL and its own stored entry, and the old ones are not recorded. The screenshot objects have the same shape and the repo answers them by refusing the unpublish outright (`handleUpdateGame`, "a game with screenshots stays public"); that is unavailable here, because every public game has a card, so the refusal would be a ban on going private. The browser half (`max-age`) is a year and does not share the constraint — a downloaded copy is the viewer's. Lengthening `s-maxage` lengthens the window; `og-card.test.ts` pins the exact string so it is not retuned in passing.

## D1 migrations

- `cloud/migrations/` is numbered (`0001_*.sql`, `0002_*.sql`, …) and **forward-only. There is no `down`.**
- Apply locally: `(cd cloud && npm run migrate:local)`.
- Applying to staging/remote is a deploy step — see the `deploy` skill (rehearse on staging before prod). Never run `migrate:remote`/`migrate:staging` unprompted.
- A **second** D1 (`SECURITY_DB`, the Skiff security-events drain) has its own migrations dir `cloud/migrations-security/`, applied out-of-band via `npm run migrate:security:{local,remote,staging}`. It is **deliberately not** wired into `./per-ankh prod deploy` (which targets `SHARE_DB` only) — apply it by hand. See `docs/security-events.md`.

## Bumping `PARSER_VERSION`

When you bump `PARSER_VERSION` in `src/lib/parser/types.ts`, also add the new string to `KNOWN_PARSER_VERSIONS` in `cloud/src/schemas/game.ts` with a one-line changelog entry above the set. The Worker rejects unknown versions with `INVALID_BLOB: Unknown parser_version`, so a frontend that ships ahead of the Worker breaks all uploads. **Deploy ordering: Worker first, frontend second.**

## Bumping `BUNDLE_SCHEMA_VERSION`

The stats bundle's cache-flush lever (`cloud/src/stats/cache.ts`). **Don't edit the constant** — it's derived as the highest key of the `BUNDLE_SCHEMA_CHANGELOG` table right above it, so you bump it by adding an entry saying what changed. Bump whenever the `ChartBundle` gains or loses a field: entries live 24h and consumers dereference every field directly, so a frontend deployed behind the Worker would read a pre-field bundle and blow up on it. A chart drawn from fields the bundle already carries needs no bump. The value is deliberately **not** restated in `docs/aggregate-statistics.md` — it sat four versions stale there across four stats PRs, so don't reintroduce it.

## Events retention

A nightly cron (03:47 UTC, `[triggers]` in `cloud/wrangler.toml`) prunes the `events` table per the policy in `cloud/src/retention.ts`: 24h for rate-limit counters, 90d for general audit, never for tournament audit. Three rules when touching events:

- **Adding a new `event_type`:** give it a home in `retention.ts` (a bucket or `KEEP_FOREVER`). Unlisted types are never deleted and are logged nightly as `unknown_types` until a policy decision is made.
- **Adding a reader of `events`:** its query window must fit inside the type's retention bucket — the floors are pinned in `cloud/src/retention.test.ts` (rate-limit reads 1h, admin stats 30d, the admin Health tab 7d); raise them there if a longer window is needed.
- **Query `events` through `env.EVENTS_DB`, never `env.SHARE_DB`.** `EVENTS_DB` is always the primary binding; `SHARE_DB` may be a D1 read-replication session on routes flagged `staleTolerant`. A replica read only sees what the session's bookmark covers, so a rate-limit `COUNT(*)` misses whatever a concurrent request just committed — an under-count, so limits fail **open** — and an audit INSERT on the session would anchor its bookmark forward and drag the rest of the handler's reads back to the primary. Helpers that count events take a real `D1Database` so a session handle won't compile; keep it that way. The rationale is in `cloud/src/d1.ts`, and the one documented exception is pinned by the guard, `cloud/src/stale-tolerant-routes.test.ts`.

## Cache posture on a new route

A shared cache sits **in front of** this Worker (`[cache]` in `cloud/wrangler.toml`), so on a hit the handler does not run — no auth check, no rate-limit spend, no audit row, no access-log line. Two platform facts make that a correctness concern and not a tuning one: an unheadered `200` gets 7200s of heuristic freshness, and `Cookie` is not in the cache key.

- **The posture is enforced, not conventional.** The wrapper in `index.ts` rewrites any response a shared cache could store, on a route that didn't declare `sharedCache`, to `private, no-store` before it leaves — so the failure mode of forgetting is a response that is privately cached rather than one that leaks. A handler that *wanted* a hit rate and didn't declare it logs `shared_cache_directive_forced`; that log line, not a leak, is the symptom to look for.
- `jsonResponse` already emits `private, no-store`, so a route that reaches for it inherits the safe posture and needs no thought. A handler that builds its own `Response` — a stream, or anything with a hand-written header block — inherits nothing from it, and should still set a directive: the reason is local to the response, and reads better there than inferred from the route table.
- A route whose body may be stored for *other viewers* declares `sharedCache` in the ROUTES table (`index.ts`) and takes an entry in `shared-cache-routes.test.ts`, which also pins the count of `public, max-age=…` sites per file. The bar is that the body does not depend on who asked, or that a `Vary` puts the dependence into the key (`GET /v1/games/:id` is the only one that needs the second form). The flag is what makes the handler's directive *reachable* — without it the response is served private.
- A shared-cacheable response carries no `X-Request-Id`: a stored entry outlives the request that filled it, so the header would replay one caller's id to everyone for the whole `s-maxage`, and a hit writes no access line to join it to.

Reads do **not** get a free pass for being read-only: `GET /v1/users/:user_id/stats` picks its scope off the session and includes the owner's private games, which is why it is `private` despite being the most cacheable-looking route on the API.

## Game / user identity & PII

- Each game records the uploader's nation (`user_nation`) and win flag (`user_won`) from the player the uploader claimed. Two writers, both deriving them the same way (`deriveUploaderColumns`): the upload picker, and the owner correcting a wrong pick afterwards via `uploader_player_index` on `PATCH /v1/games/:id`, which also moves the `player_summaries.is_uploader` flag and needs no reparse — the roster is already in the blob. Re-uploads from a different perspective still produce a new game record.
- Upload supports an "observer" mode (`uploaderIndex === null`) for tournament admins archiving matches or users uploading a friend's save. Server records nation and won as NULL, no `is_uploader=TRUE` rows, no `online_id` captured.
- Multiplayer games store `online_id` (Steam/GOG/Epic) per human player in the `player_roster` blob. For anonymous share viewers it is stripped via a deep walk (`stripOnlineIds`/`stripOnlineIdsDeep` in `cloud/src/games.ts`) before the blob is returned; owners keep it. `discord_id`/`username` live only in D1 metadata, never in the share blob. **Never put PII in a log field** — the `PII_KEYS` deny-list in `cloud/src/log.ts` is the last line of defense, not the first.
- The game writes each player's email address into the save, as the `Email` attribute of `<Player>` (`Player.writeGameXML`). R2 keeps the save ZIP as uploaded, and `readZipDownload` (`cloud/src/games.ts`) blanks every value when it serves the ZIP to someone other than its owner: another user's `GET /v1/games/:id/download` of a public game, and every `GET /v1/challenges/:number/map`. The owner's download and the admin download serve the stored bytes, because a bulk reparse posts them back and the dedup key is their hash. A new path that serves a save ZIP to anyone else goes through `readZipDownload` with `blank` set.
- Map pins (`pings`, 2.30.0+) are the only blob field carrying player-authored free text, and the read does not narrow them: a non-owner gets every seat's, like every other blob field. The save writes every seat's pins, including seats that did not write the file. So another player's note text is readable by anyone who can open a public game, with no moderation gate in front of it — unlike a screenshot, which is screened before anything is stored. `handleGameDownload` serves the same text by a second route: the ZIP, every seat's `<Pings>` included, to any signed-in user once `is_public = 1`. The in-game team gate (`buildTileTooltipPingText`, `HelpText.Game.cs:5325-5332`) is a gate on a live game, where a note is a player's standing plan, and the save does not carry it. `MAX_PINGS` (`cloud/src/schemas/game.ts`) bounds the array at upload — that cap is about unbounded player-authored text, not about who reads it.

## Workers AI spend (`cloud/src/ai-usage.ts`)

The hard ceiling on Workers AI spend (issue #413). Three rules:

- **Every model call goes through `runMetered`.** It checks the budgets, reserves a row in `ai_usage` at the call's worst case, runs the call, and settles the row with the tokens the reply reported. It is the only code that reads the `AI` binding, and `ai-usage.test.ts` fails on a second reader. A new call site takes a new `AiFeature`, a price in `FEATURE_PRICES`, a daily ceiling in `DAILY_CEILING`, and a reservation that is an upper bound on what the call can be billed.
- **Per-account limits do not bound spend.** Signup is open, so a limit per account multiplies by the number of accounts. The monthly budget is the bound, and it is one pool: a feature that spends it switches the others off until the UTC month turns. Explore ask, the classifier and the momentum summary each have a daily ceiling. Abuse of one pauses that feature for the day, and spending the whole pool takes more than one day.
- **Prices are constants.** `ASK_PRICES` and `CLEF_PRICE_PER_M_INPUT` are read off Cloudflare's pricing pages. A price change makes the ledger wrong until the constant moves, and nothing detects it.

## Screenshots (`cloud/src/screenshots/`)

User-uploaded game screenshots, screened by a Clef classifier before anything is stored (issue #289). Four rules that aren't visible from the code that enforces them:

- **The request is the thresholds.** `clef.ts` holds the state string, the five questions and the conjunctive gate, and the eval (`npm run eval:screenshots`) imports them rather than restating them. The numbers in `BANDS` were fitted against that exact text on that exact model variant over `test-data/screenshots/` — so editing a question, or swapping `clef` for `clef-flash`, invalidates every band and means re-running the eval. They are code constants, not wrangler vars, because only a deploy can move the question and its band together.
- **A screenshot requires its game to be public,** which is what lets the objects be served from a cacheable public host with no per-request gate. Both writers enforce it: the upload endpoint refuses on a private game, and `handleGamePatch` refuses to unpublish a game that still has screenshots. Readers therefore filter on `hidden_at` only — don't add an `is_public` join.
- **The gate fails closed.** A classifier error, or an answer `readClefAnswers` can't narrow, refuses the upload. Clef returns a probability for anything rather than declining, so failing open would be a gate only while the model was up.
- **The test isolate has no `AI` binding.** Workers AI has no local simulator, so a declared `[ai]` binding makes the vitest pool open a remote proxy session against the account — fatal on a checkout that never ran `wrangler login`, and account-touching on one that did. `vitest.config.mts` strips the section from the config it builds the isolate from, and the tests replace `env.AI` with a stub; the long version is in that file. `wrangler dev` keeps the binding, so driving an upload locally spends real inference.

## Guides (`cloud/src/guides/`)

User guides with inline screenshots, screened by a Clef text gate on publish (issue #401). Four rules the code does not show:

- **The text thresholds are fitted to the request.** `FAIL_AT` in `guides/clef.ts` comes from `npm run eval:guides -- --repeat 3` over `test-data/guides/` (see its README), and the table it came from sits beside it. As with the screenshot bands, editing the context, a question, or what `flattenGuide` in `src/lib/guides/flatten.ts` writes invalidates them, and the eval has to be re-run. `guideExcerpt` in the same file is not sent to Clef, but it shares the `inlineText` and `blockTexts` helpers with `flattenGuide`, so an edit to either helper counts.
- **The allowed node list is one module.** `src/lib/guides/content.ts` is read by the editor's extension list, the valibot schema, the renderer, the flattener and the Markdown writer (`src/lib/guides/markdown.ts`, the export). `guides/editor-schema.test.ts` fails if the editor's Tiptap schema and the list disagree; a node added to the list without a validator schema fails to compile; and `guides/markdown.test.ts` fails on a node or mark its fixture does not show written as Markdown.
- **Two document slots, and the classified text is the published text.** Autosave writes `working_*` unclassified; publish classifies the working copy it read and copies exactly that, so a refused publish of changes leaves `published_*` live.
- **A takedown closes the row.** No reader returns a taken-down guide, the author's own included, and its images are deleted and purged. Guide images share `SCREENSHOT_BUCKET` under `guides/`, use the screenshot gate without its long-edge floor, and refuse the review band rather than queueing it.
