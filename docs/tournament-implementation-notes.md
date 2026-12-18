# Per-Ankh Tournament Implementation Notes

> **⚠️ Partially stale (as of 2026-06-30).** The **Status**, **Open Work**, and **Operational checklist** sections are pre-launch and superseded — the feature is live and there are 28 migrations (not the 8 local-only this doc describes). The “What landed” and “Workflow shape” content is still accurate. See `docs/doc-audit-2026-06-30.md`.

Companion to [`tournament-feature-spec.md`](./archive/tournament-feature-spec.md). The
spec describes _what_ the tournament feature does at the goal level; this
file records _what was built_, _what we deferred_, and _what still needs to
happen_ before the feature is production-ready.

## Status

Tournament feature is shipped on the `tournament` branch (commit `8de96ff`
and follow-ups). First-pass code review punch list (32 items) is fully
closed. Second-pass hardening — per-user admin rate limits, anonymous-read
rate limits, Content-Type strictness on JSON endpoints, per-mutation audit
log, plus `requireMatchParticipantOrAdmin` dead-code removal and the
`games.ts → tournament/authz` SQL-dedup refactor — landed in commit
`901276e`. Post-hardening UX work: auto-advance rounds (`ad25f08`), SVG
bracket + W-L flow viz (`336c5af`, `a242f8a`), admin/match routes
collapsed into modal-driven public page (`5972110`), admin result entry
on pending matches (`c1d9baf`), match status rename `reported → complete`
(`0ec0c75` + migration `0010`), admin-configurable per-script map options
(`535cf38` + migration `0011`), the private-beta allowlist that originally
gated every tournament surface (`457e406` + migration `0012`, since opened
to the public in `5e19cb4` — now gates creation only), and the matching
`LINKED_TO_ACTIVE_TOURNAMENT` lockout + post-completion SET NULL trigger
on `handleGameDelete` (migration `0013`). Remaining open items below are
operational deploy steps, not code.

## What landed this session

A two-day push from "spec exists" to "feature works end-to-end on local
D1." Functional but with known gaps (next section).

### Schema (D1)

Eight migrations applied locally; not yet remote.

- `0006_tournaments.sql` — 5 new tables:
  - `tournaments` — metadata + lifecycle status (`setup`/`swiss`/
    `championship`/`complete`) + admin-configurable swiss/map config
  - `tournament_admins` — per-tournament admin grants (CLI-only writes)
  - `tournament_slots` — stable bracket positions; admin pre-fills with
    Discord usernames, user_id populated on first OAuth login
  - `tournament_rounds` — per-phase, per-division round state machine
  - `tournament_matches` — slot vs slot, with `winner_slot_id`, `game_id`,
    map_script, pick-order winner
- `0007_tournament_match_player_indexes.sql` — adds `slot_a_player_index`
  and `slot_b_player_index` columns to `tournament_matches`. Records which
  roster position in the linked save corresponds to each slot. Enables
  future cross-match analytics that join slot → player_summaries.
- `0008_tournament_match_index.sql` — stable 1-based `match_index` column
  for deterministic championship follow-up pairing. Closed code-review
  item #3 (matches in a round shared `datetime('now')` timestamps to the
  second, so `ORDER BY created_at` was undefined within a round).
- `0009_swiss_seed_not_null.sql` — BEFORE INSERT / BEFORE UPDATE triggers
  on `tournament_slots` enforcing `swiss_seed NOT NULL` for swiss-phase
  rows. Closed code-review item #22 (`compareForPairing` null fallback
  was an untested branch).
- `0010_match_status_complete.sql` — rename match status `'reported'` →
  `'complete'`. The original name described the trigger (`/report`
  endpoint) and stopped fitting once admins could record results without
  a save and the `/report` endpoint was removed. `'complete'` also
  aligns with `tournament_rounds` and `tournaments` terminal status.
- `0011_tournament_map_script_options.sql` — adds
  `tournaments.map_script_options` (JSON, defaults to `'{}'`). Holds
  admin-configured per-script overrides for `MAP_OPTIONS_*` values; the
  auto-map-assignment block reads these instead of the XML `<Default>`
  when present. Backwards compatible: an empty object means "use XML
  defaults," which is what every existing tournament does.
- `0012_tournament_beta_users.sql` — adds `tournament_beta_users` (PK
  `discord_id`, optional `user_id` filled in at login). Originally backed
  the `requireTournamentBeta` gate that hid the entire tournament product
  from non-beta callers (404, not 403); since `5e19cb4` the feature is
  public and this allowlist gates tournament *creation* only
  (`isTournamentBeta` → 403 `TOURNAMENT_CREATE_FORBIDDEN`).
  Operator-managed only via
  `./per-ankh admin tournament beta-{grant,revoke,list}`. Claim flow
  mirrors `tournament_slots`: operator pre-inserts by `discord_id`, login
  pins `user_id` so later checks use the fast PK lookup.
- `0013_tournament_match_game_set_null.sql` — BEFORE DELETE trigger on
  `games` that nulls `tournament_matches.game_id`. Pairs with the new
  `LINKED_TO_ACTIVE_TOURNAMENT` 409 on `handleGameDelete`: during an
  active tournament the worker refuses the delete; after the tournament
  marks complete the trigger lets the delete proceed cleanly, dropping
  the match→game link but preserving `winner_slot_id` and `status`.
  Triggers were chosen over the ALTER-via-create-new-table dance for the
  same reason as `0009` (low write rate, less failure-prone than
  toggling `PRAGMA foreign_keys`).

### Worker (cloud/)

- `cloud/src/tournament/` package (algorithms + handlers):
  - `types.ts` — in-memory shapes for the pure-function algorithms
  - `rng.ts` — seeded mulberry32 PRNG + shuffle for deterministic
    map-assignment seeds
  - `standings.ts` — wins/losses derived on read from `tournament_matches`
    (no stored W/L on slots); Median-Buchholz + Solkoff computation; rank
    cascade with stable secondary sort by `swiss_seed`
  - `pairing.ts` — Swiss pairing algorithm: round 1 fold-paired by
    swiss_seed, round 2+
    bucketed by (wins, losses) with top-half-vs-bottom-half pairing,
    rematch avoidance via in-bucket swap, bucket spillover (odd bucket
    floats one slot down), bye assignment for odd active counts
  - `maps.ts` — auto-map-assignment per match with anti-repeat preference
    (unplayed > min-combined-play-count with alphabetical tiebreak)
  - `bracket.ts` — `largestPowerOfTwoAtLeast`, `standardBracketPairs` (recursive 1-vs-N seeding), `buildChampionshipRound1` (variable qualifier counts with byes for top seeds), `readyChampionshipMatches` (the R2+ matches whose two feeders are both decided; adjacent-winner pairing)
  - `data.ts` — D1 row types + shared queries + row → ref adapters
  - `authz.ts` — `requireTournamentAdmin`, `requireMatchParticipantOrAdmin`
    `isTournamentAdmin`, `AuthzError`
  - `public.ts` — 7 anonymous-read handlers (list, detail-by-slug,
    standings, bracket, rounds, matches, match detail) + a new
    `handleGameTournamentLink` for the game-detail page banner
  - `player.ts` — `handleMyTournaments`, `handleMyAdminTournaments`,
    `handleMyMatches`, `handleDismissBanner` (the `/report` endpoint
    and its handler were dropped — upload is now the report; see
    "Design notes" below)
  - `admin.ts` — 8 admin handlers + the lifecycle state machine
    (`handlePatchTournament`, `handleBulkCreateSlots`, `handlePatchSlot`,
    `handleDeleteSlot`, `handleStartTournament`, `handlePatchMatchMap`,
    `handleRetroEditMatch`, `handleTransitionChampionship`). All
    `requireTournamentAdmin`-gated.
- `cloud/src/schemas/tournament.ts` — Valibot validators for every admin
  body
- `cloud/src/games.ts` — extended `handleGameUpload` to accept optional
  `tournament_match_id` + observer-mode slot mappings. The upload itself
  derives the winner from the save data (auto-report), force-publics the
  game, drops it into the user's "Tournament: {name}" collection, and
  links it to the match (first-upload-wins for participants; admin observer
  uploads override).
- `cloud/src/games.ts:handleGamePatch` — `is_public` lockout: refuses
  is_public=false on games linked to an active tournament match
- `cloud/src/auth.ts:handleDiscordCallback` — slot-claim splice between
  user upsert and `createSession`. Two-step lookup: pinned `discord_id`
  first (handles Discord renames), then `discord_username` fallback for
  first-time claims. Closed-beta `ALLOWED_DISCORD_USERNAMES` allowlist
  removed.
- `cloud/src/index.ts` — ~22 new routes, threaded ExecutionContext through
  RouteHandler (was needed for the now-removed Cache API memoization on
  /standings + /bracket; cache removed when it caused stale standings via
  `Cache-Control: max-age=30` leaking to the browser)
- Test runner added: `vitest` + 52 unit tests across the pure-function
  algorithm modules (`*.test.ts` colocated). All pass.

### Frontend (src/)

- `src/routes/tournaments/` — public list (`+page.svelte`) and tournament
  home (`[slug]/+page.svelte`). Match detail and admin surfaces were
  initially separate routes; commit `5972110` collapsed them into the
  public page driven by `MatchModal` and `TournamentSettingsModal`. No
  nested `/admin/` or `/matches/[match_id]/` routes.
- `src/lib/tournament/` — `TournamentCard` (since removed: the home
  page's tournament rail was its last consumer, and the listing uses
  `TournamentRowCard`), `SwissStandings`,
  `SwissFlowBracket` (per-division W-L bracket SVG, replacing the old
  cards-by-round list), `ChampionshipBracketTree` (single-elim SVG with
  elbow connectors), `MatchModal` (per-match view + admin-gated
  retro-edit and pairing-edit affordances), `TournamentSettingsModal`
  (admin tournament/slot management), `TournamentBanner` (global
  enrollment / pending-match nag), `SlotUsernameCell` (inline
  substitution editor), `map-scripts.ts` (shared map-script labels)
- `src/lib/stores/tournamentNotice.ts` — module-scoped writable store for
  the global enrollment banner
- `src/lib/api-cloud.ts` — added 20+ tournament client methods + types
- `src/lib/BulkUploadModal.svelte` — extended with `tournamentMatchId`,
  `observerMode`, `slotALabel`/`slotBLabel`, and `doneRedirect` props.
  Observer mode swaps the "which player are you?" picker for a single
  slot-A picker; slot B is inferred from the other human in the roster
  (tournament matches require exactly 2 humans).
- `src/routes/upload/+page.{ts,svelte}` — reads `tournament_match_id`, `return_slug`, `observer` query params; resolves slot labels from the tournament page read (`getTournamentPage`) for the observer picker; passes the match URL as `doneRedirect` so the Done button returns to the match page.
- `src/routes/games/[id]/+page.{ts,svelte}` — fetches
  `getGameTournamentLink` (anonymous, cheap) and renders a "Linked to
  match in X" banner via the `preTabs` snippet
- `src/routes/dashboard/+page.{ts,svelte}` — added "My Tournaments"
  section with pending-match counts
- `src/routes/+layout.{ts,svelte}` — fetches `getMyTournaments` after
  `getMe` for signed-in users; mounts `<TournamentBanner />` above
  `<main>` to surface enrollment hits

### CLI

- `scripts/admin/commands/tournament.ts` — `create`, `list`, `show`,
  `grant-admin`, `revoke-admin`, `delete` subcommands. Nested under
  `./per-ankh admin tournament <sub>`.
- `scripts/admin/wrangler.ts` — added `--local` global flag so admin
  subcommands can target `.wrangler/state` D1/R2 during dev.
- `scripts/admin/index.ts` — wired the new subcommand group + the
  `--local` flag.

### Workflow shape (settled during the session)

The biggest design-shape decisions, in case anyone needs to remember why:

- **Upload is the report.** Players upload their save and the worker
  derives `winner_slot_id` from `match_metadata.winner.winner_player_xml_id`
  matched against the slot↔player-index mapping. There's no separate
  "report match" action. The old `ReportMatchModal` was deleted; the
  `POST /matches/:match_id/report` endpoint was deleted.
- **First-upload-wins.** Participant uploads to a pending match → match
  flips to `'complete'` with `winner_slot_id` derived from the save.
  Participant uploads to an already-completed match → save lands in
  their library but match link is unchanged. Admin observer upload is
  the only override path. Admins can also record a result on a pending
  match from `MatchModal` without any save upload (forfeit or
  played-but-no-save) — commit `c1d9baf`.
- **Auto-advance on match report.** Only two admin gates remain: `POST /v1/tournaments/:id/start` (setup → swiss + Round 1 for both divisions in one batch, all rounds created `status='in_progress'`) and `/transition-championship` (still admin-gated because cascade ties at the cutoff may need `override_ranks`, and the admin signals end-of-Swiss). Everything else happens through `maybeAdvanceAfterMatchReport` in `cloud/src/tournament/admin.ts`, invoked from the upload flow (`games.ts` after the match UPDATE) and from `handleRetroEditMatch` on pending → non-pending transitions: when the round's last pending match flips to a terminal status (`complete` / `forfeit` / `bye`), the helper closes the round and either spawns the next round in-place (Swiss in the same division if `round_number < swiss_max_rounds`, championship if the prior round had > 1 match) or auto-completes the tournament (championship 1-match final). The `pending` round status dropped out of the application flow; rounds go straight to `in_progress`. Since #488 the championship no longer advances by round: `advanceChampionship` creates each R2+ match as soon as both of its feeders are decided, closes a round once all of its matches exist and are decided, and completes the tournament on the final. It runs on every championship report or edit, and at the end of the transition (adjacent R1 byes decide an R2 match before anything is reported). System-triggered audit entries (auto-generation, auto-completion) land under `event_type='tournament_system'` with `user_id=NULL`, keeping them out of the per-admin rate-limit count.
- **Transition validates before mutating (#50).** `handleTransitionChampionship` parses the request body (`TransitionChampionshipSchema`) before it auto-closes any in-progress Swiss rounds via `autoCloseRoundIfReady`, so a malformed body is rejected (400) before any round state is written. Authz runs before both; valid requests (`{}` or `{override_ranks:[...]}` — all the UI sends) are unaffected, since a successful parse has no side effects.
- **User deletion must clear tournament FKs.** `tournament_admins`, `tournament_slots.user_id`, `tournament_matches.reported_by_user_id`, and `tournament_beta_users.user_id`/`granted_by_user_id` reference `users(user_id)` with **no `ON DELETE CASCADE`**, so a bare `DELETE FROM users` hits an FK error for anyone who ever touched a tournament. `nuke-user` (`scripts/admin/commands/security.ts`) clears these first — deleting the NOT NULL / own-row references and nulling the nullable ones. The `slot_a/b_user_id` and `caster_user_id` snapshot columns (migrations 0024/0025) are plain TEXT with no FK and are left intact.
- **Known retro-edit edge (Swiss).** `downstreamBlocked` only blocks on _non-pending_ later-round matches, so a Swiss retro-edit is permitted after auto-advance has paired the next round (all its matches start pending). If the edit flips a winner those pairings were computed from, the pairings go stale, and no endpoint re-pairs a round.
- **Championship edits and the fed match (#488).** A championship match feeds exactly one match, so an edit is checked against that one instead of against later rounds. If the edit would change who sits in the fed match and that match is reported, the edit is refused (`DOWNSTREAM_BLOCKED`). If the fed match is pending, it is deleted in the edit's batch and `advanceChampionship` creates it again once both feeders are decided. `handleRetroEditMatch` and `linkTournamentMatch` (an admin observer upload to a reported match) both apply this, and the upload also checks before it stores anything. `fedMatchBlockReason` reads ahead for the refusal message; the write does not rely on that read. `fedMatchStatements` finds the fed match by bracket position inside the batch, so a fed match created or reported between the read and the write is still deleted or still refuses the edit. Every check compares the fed match's seats with the new winner, so a fed match left stale by an edit made before #488 is caught too. Since #506, a match after round 1 lists the better seed first. The winner of the edited match can sit in either seat of the fed match. The check is that the new winner is in neither seat.
- **Duplicate guards for the championship (#488).** `UNIQUE(tournament_id, phase, division, round_number)` on `tournament_rounds` does not stop a second championship round row: division is NULL there, and SQLite treats NULLs as distinct. The championship round insert checks for an existing row instead. Migration 0068 adds `UNIQUE(round_id, match_index)` to `tournament_matches`, and the match insert does nothing on a conflict with it. The match insert also requires both feeders to still hold the winners it seats, so a creation that races an edit cannot seat the old winner.

## Open work

Operational deploy steps only — all code-level open items closed in
`901276e`.

### 1. Remove the `ALLOWED_DISCORD_USERNAMES` prod secret

**Status:** code closed (no grep hits in `cloud/`), operational cleanup
pending. Run after next deploy:

```
cd cloud && npx wrangler secret delete ALLOWED_DISCORD_USERNAMES
```

Not security-load-bearing — just removes confusing dead state from the
prod config.

### 2. Apply migrations to remote D1

Eight tournament migrations are applied locally only:
`0006_tournaments.sql`, `0007_tournament_match_player_indexes.sql`,
`0008_tournament_match_index.sql`, `0009_swiss_seed_not_null.sql`,
`0010_match_status_complete.sql`,
`0011_tournament_map_script_options.sql`,
`0012_tournament_beta_users.sql`,
`0013_tournament_match_game_set_null.sql`. Run
`(cd cloud && npm run migrate:remote)` or `./per-ankh prod migrate` when
ready to deploy. Rehearse on a throwaway D1 first per `CLAUDE.md` policy.

### Historical note: Cache strategy on /standings + /bracket

We previously had Cache API memoization on `/standings` and `/bracket`
(30s TTL) but removed it because the `Cache-Control: max-age` header
was caching client-side and breaking `invalidateAll`. With the
anonymous-read rate limit now in place (`TOURNAMENT_VIEW_PER_HOUR` in
`cloud/src/tournament/limits.ts`), a Worker-side-only cache layer (no
client cache header) is the better long-term shape if read latency
becomes a concern.

## Verified — left as-is

These were originally tracked as "open work" but are audit/verification
items, not pending code. Recorded here as design history; spot-check
before the live tournament.

### Discord ID-based identity flow

When a Discord user renames their handle:

1. Pre-claim: admin set `slot.discord_username = "olduser"`. User changes
   handle to "newuser" before claiming. The username-based claim never
   fires — admin must manually update the slot's `discord_username` field.
   Mitigation: admin uses the inline slot list on the tournament home
   page (`SlotUsernameCell`) to substitute the new handle.
2. Post-claim: `slot.discord_id` is pinned at first claim. Subsequent
   logins match on `discord_id` regardless of username changes. ✓
3. Two users with handles `becked` and `Becked` (Discord disallows case
   collisions globally; but worth not assuming). Our code lowercases
   everywhere. ✓

### Re-import edge case for tournament-linked games

When a player re-uploads the same save (newer parser_version), the
existing re-import path preserves `is_public`, `collection_id`, and
`created_at` on the games row. But the worker's tournament-link block
runs again, which would re-derive winner + re-link the match. With
first-upload-wins, the second attempt's UPDATE would be a no-op (status
already `'complete'`). That's correct behavior — sanity-test before live
tournament.

## Deferred decisions

### 1. ~~Championship bracket visualization (cards vs SVG)~~ — shipped

Closed: `ChampionshipBracketTree.svelte` is an SVG tree
with elbow connectors (commit `336c5af`). Swiss phase got
`SwissFlowBracket.svelte` instead of standings tables at the same time.
Power-of-2 advance count means no bye geometry to worry about.
Subsequent polish in `a242f8a` tightened the round-column min-width.

The tree has two layouts (#448). At the page's `wide` container size it is two-sided. The first half of each round before the final runs in from the left edge, and the second half mirrors it from the right edge. The final sits in the middle column. Below that size, the tree runs left to right with one column per round. A bracket too wide for two sides, 64 seats and up, runs left to right at every size.

### 2. Cross-match analytics pages

Spec §13 puts this out of scope. Data is there (slot_a/b_player_index,
linked games, player_summaries) — surface is what's missing. Separate
doc when we get to it.

### 3. Tags evolution of collections

Many-collection-per-game. Schema change is straightforward but defers
to its own pass.

### 4. Notifications

Email or Discord pushes on match pairing / round close / etc. Pull-only
for the first tournament.

### 5. Forfeit / disputes workflow

The admin controls inside `MatchModal` are the manual override path —
admin sets `status='forfeit'` (or `'complete'`) and `winner_slot_id`
without an upload, on either a pending or already-completed match. No
formal dispute workflow; admin's call.

## Reviews to schedule

We have time. Two passes worth doing before launch:

### Architecture / design review

Things worth a fresh look:

- **Authz centralization**: the `games.ts → tournament/authz` dedup is
  done (`isTournamentAdmin` is now the single source of truth). Bigger
  pattern: are there other places where authz logic is duplicated rather
  than going through `authz.ts`?
- **Cache strategy on read endpoints**: we removed the Cache API
  memoization on standings/bracket. Is per-Worker LRU + no client cache
  header the right shape? Or just keep the simple recompute-every-read
  pattern given tournament scale?
- **The match upload winner-derivation flow**: it's a meaningful
  branching point in `handleGameUpload`. Worth extracting into a
  named helper (`deriveMatchLinkage(blob, tournamentContext, ...)`)
  rather than inlining ~150 lines of branching logic.
- **Schema decisions**: any of the "we decided X, persist it for future
  use" calls worth revisiting? `slot_a/b_player_index` columns vs a
  separate join table for cross-match analytics is one.
- **Component boundaries on the frontend**: the modal-driven refactor
  (`5972110`) moved per-match pairing/retro-edit state into
  `MatchModal.svelte`, which owns its own edit state. The earlier
  `RoundMatches.svelte` prop-threading smell is gone. Worth re-auditing
  whether `[slug]/+page.svelte` is now doing too much top-level
  orchestration that should push into the bracket components.

### Cybersecurity review

The pre-existing cloud-rewrite security review (since removed from the public
repo; open findings now tracked in private security advisories) covered the core
app. New surfaces in this branch warrant a fresh pass:

**New attack surface**:

- ~22 new endpoints under `/v1/tournaments/*` and `/v1/users/me/*`
- `POST /v1/games` extended with tournament fields
- `/v1/games/:id/tournament-link` (new anonymous read)
- OAuth callback path got a new D1 write (slot claim) — potential
  injection vector if discord_username isn't properly sanitized at
  insert (we use parameterised queries; should be safe but worth
  re-verifying)

**Specific things to look at**:

1. **Authz bypass paths**: is there _any_ code path that mutates
   `tournament_admins` without going through the CLI? Greppable answer.
   What about `tournament_slots.user_id` — only the slot-claim
   batch in `handleDiscordCallback` writes it; verify no admin endpoint
   can flip another user's slot.
2. **Race in slot claim**: two simultaneous OAuth callbacks from the
   same user (rapid clicks) both run the slot-claim UPDATE. The
   `WHERE user_id IS NULL` guard means only one wins. Verify no
   degenerate case where both succeed and one slot ends up double-claimed.
3. **Cross-tournament leakage**: standings response includes
   `discord_username` per slot. Confirm no PII leak through other
   public endpoints (the existing PII scrubber in `cloud/src/log.ts`
   was audited; the new endpoints inherit it). Discord usernames are
   public-by-design; OK to expose. Verify Discord IDs are NOT exposed
   on any public endpoint (they aren't — only stored internally).
4. **Upload abuse**: sign-in is limited to members of the Old World Discord server when `DISCORD_GUILD_ID` and the `DISCORD_BOT_TOKEN` secret are both set (issue #486). An environment without the token gives an account to anyone who completes Discord OAuth. (The `INVITE_CODE` passphrase that once gated sign-up was removed at release.) The server's invite is public, so account creation is still bounded by Discord's own anti-abuse. The real backstop is the per-user/per-IP/global upload rate limits, which apply regardless of how the account was created. Spam vector: confirm the per-IP upload limit holds against many fresh accounts from one source.
5. **Admin retro-edit downstream guard**: for championship matches,
   the guard refuses if _any_ later-round championship match has
   non-pending status. This is the coarser-but-safe variant
   (vs. the bracket-reachability check the plan mentioned). Confirm
   that's still the right call.
6. **The `is_public` and delete lockouts**: tournament-linked games
   force-publish. The patch-side lockout means owner can't take them
   private while the tournament is active. The delete-side lockout
   (`LINKED_TO_ACTIVE_TOURNAMENT` on `handleGameDelete`, plus migration
   `0013`'s BEFORE DELETE trigger on `games`) means owner also can't
   delete the save mid-tournament; after `t.status='complete'` the
   trigger nulls the match's `game_id` and the delete proceeds.
   Verify both behave symmetrically and that there's no race where the
   tournament transitions to `'complete'` mid-upload/-delete and either
   lockout misfires.
7. **Slot↔player_index trust**: in admin observer uploads, the admin
   maps slot→player*index. Nothing validates the mapping is \_correct*
   (just that the indexes reference humans). Trust model: admin trusted.
   Same trust as first-report-wins — acceptable per user.
8. **CSP `connect-src`**: we updated the dev detection in
   svelte.config.js (`argv.includes("dev")` vs `argv[2] === "dev"`) to
   make it more robust. Verify prod CSP doesn't include localhost.
9. **The `is_viewer_admin` field on GET /tournaments/:slug**: exposes
   admin status to the requester only (not third parties). Cookie-gated
   via `sessionFromRequest`. Verify the field doesn't leak to
   anonymous readers (it shouldn't — `is_viewer_admin = false` for them).

## Video archive — how a video finds its match

The Videos tab renders **match → part → angle**: a match is one game, played across one or more parts (its `parts[]` sittings), each of which may have been filmed from several angles — a caster's broadcast, or a player's own point of view. All three levels already existed in the schema; what the stored data lacked was the link from a video to a match. The rules below are the non-obvious ones, recorded because each was arrived at by getting it wrong first. They live in `cloud/src/tournament/video-archive.ts`.

**Parts come from broadcast windows, not titles.** A video occupies its air time plus its duration, and recordings within two hours of each other are one part. Titles cannot do this job: on the 2026 tournament one caster tagged two parts four days apart "Part 2", another tagged a continuation "Part 4b", and several videos carry a match number belonging to someone else's game — two different matches are both titled "Match 013". Grouping by calendar day fails too: match 3 played at 17:00 and again at 23:00 on 4 July.

**The two-hour window is bounded from above, not just below.** Grouping runs per match, so the only thing a wider window can wrongly merge is two sittings of one match played the same evening. Its upper bound is the shortest real gap between two of those, which on this tournament is match 3 finishing at 20:23 and sitting down again at 23:01: anything past roughly 2h35m folds its two parts into one. Its lower bound is the longest real break inside one sitting, which has only been observed to sit under two hours, not measured. Raising it needs evidence from a tournament showing a longer mid-sitting break.

**Air time is only trustworthy for live content.** `published_at` is re-dated to the broadcast start where `videos.list` reports one; a VOD recorded locally and uploaded later keeps its upload instant, and if that is more than two hours from any other camera it opens a part of its own. Carrying "this date is a broadcast start" on the video payload, so such an upload can be folded into the sitting it belongs to, is the known follow-up.

**A part is priced at the union of its angles' windows.** Several cameras on the same hours collapse to those hours, and cameras that relayed one long session between them add up. Pricing a part at its longest single camera — the first rule tried, and it looks right — reported match 80 as five hours of a ten-hour game, because three channels had tiled it between them: 14:02→17:25, 17:25→22:24, 22:49→00:10.

**Attribution prefers a stored link, then the roster.** A `parts[].streams[]` URL naming a video wins outright, because a human said so — which only 47 of the 195 stored links do. Otherwise the title is matched against the tournament's own roster — never against the match number in that title. Three rules widen as they get less certain: exact equality at any length a real handle reaches (this tournament has a player called "PS"), unique prefix from three characters (uploaders write "Cliff" for CLIFF123, "Nestor" for NestorLN), and one edit from six, counting a transposition as one edit rather than two ("Queztal" for Quetzal). That resolves 185 of 196 videos with no ambiguous pairings. The eleven it misses are real-name aliases and an emoji handle, which no rule reaches — those need a stored link, and they are why the endpoint returns an `unattributed` bucket instead of dropping them.

**Which two names, though, is not "the first two".** Casters here are often players, and a title that credits the caster first ("ant casts alcaras vs phielp") used to hand the game to ant-v-alcaras, silently, because that pairing exists. So a "v"/"vs"/"versus" between two roster names is believed outright; without one, every pair of names the title mentions is tried and only a title whose names fit exactly one pairing is placed. Bracket and schedule words — div, swiss, semi, week — are stop words for the same reason: each is a unique prefix of some plausible handle, and "Div 2" resolving to a player called Divine put a stray name at the front of the title.

**The thresholds are fitted to one tournament's typos.** A roster that breaks them will do so silently, because the result is a boolean rather than a confidence the handler could refuse. Before a second tournament runs on this, make the matcher return a score and let anything uncertain fall into `unattributed`, where a human sees it.

**Cast or point of view is asked of the record first, and only then of the title.** Who played a match is on the match; who cast a sitting is on the part, in `casters[]` (migration 0029), and both carry a `user_id` for an account that linked its channel. Across the 2026 tournament 205 of 243 stored parts name at least one caster, and 244 of 255 caster entries carry that id (local D1 snapshot, 2026-10-04) — so for most footage the question is answered rather than guessed. An uploader who is one of the two players is a point of view (a player casting their own game is still watching their own screen); an uploader on record as a caster is a cast. Only when the uploader is neither does the classifier fall back to a `\bpov\b`/`\bcast\b` title tag and then to comparing the channel name against the two handles — the weakest rule it has, and the one that reads a player whose handle begins with a caster's channel name ("OldWorldEnjoyer" on channel "Old World") as a point of view.

**A video with no runtime is listed, not dropped.** A broadcast still running has no runtime yet, and it is the one video a live tournament's Videos tab exists for; it sits in its part as an unpriced angle. Without a `YOUTUBE_API_KEY` every video is in that state — the keyless RSS fallback states no length — so the archive lists what it can attribute, priced at zero and dated by VOD publish instant, and the response says `source: "feed"` so the tab can say so rather than show an empty grid.

**Known gaps, none of which this addresses.** Of the 195 stream links stored across the tournament, 148 are bare channel `/live` URLs that stop resolving once the broadcast ends and only 47 name a video id (local D1 snapshot, 2026-10-04); a scheduled job to rewrite them to the permanent VOD address is designed but not built. Eighteen recordings were never added to the playlist and are invisible to a playlist-based read. Two parts went out on Twitch only.

## Timezone — what the scheduling DM reads, and why it is three columns

The DM an admin pastes into Discord ends with a line per player: "<name> is <their timezone>". Until migration 0055 the only source it had was `tournament_slots.signup_answer` — free text, answering whatever question the admin had configured, which on every tournament run so far has been "What is your timezone?". Two things were wrong with that, and they need different fixes.

**A typed label is right half the year.** "EST" typed in March describes a zone the player leaves in April. Storing an IANA zone id instead lets the DM state the offset the player is actually on at the moment it is written, which is what `formatTimeZone` (`src/lib/utils/formatting.ts`) does — "America/New_York (EDT, GMT-4)".

**An answer stored on the seat describes whoever sat in it first.** `handlePatchSlot` writes `signup_answer` only when the patch carries it, so substituting a slot's occupant leaves the departed player's answer in place and the DM prints it under the new player's name. No amount of validation fixes that, because the value is attached to the wrong thing. `users.timezone`, read through the slot's `user_id`, is attached to the player — and `claimTournamentSlots` runs on every `/v1/auth/me` rather than only on the OAuth callback, so an already-logged-in substitute links their account to the seat on their next app load and the DM corrects itself with no admin action.

So the order is account zone, then slot zone, then signup answer, then "(timezone TBD)". The first two steps are resolved server-side by `slotTimezone` (`cloud/src/tournament/data.ts`) off the `LEFT JOIN users` the slot loaders already perform; the last two are the DM's own, in `schedulingZone` (`src/lib/tournament/slot-identity.ts`). Splitting it there is deliberate: the free-text answer is not a zone and must never be formatted as one, and the placeholder is DM copy rather than data.

The slot column earns its place as the second step, not the first. A registrant with no Per-Ankh account zone still gives one at signup, and that is the only zone their seat will ever have; it travels with the occupant on a slot swap (`handleSwapSlots`), like `signup_answer`, because a swap moves identity rather than reassigning a seat.

A championship slot is a fresh row that copies neither the Swiss slot's `signup_answer` nor its zone. The bracket read (`buildBracket`) reads both through `source_slot_id` (migration 0065) to the Swiss slot it was seeded from: the zone as one more rung after `slotTimezone`, the answer when the championship slot has none of its own. A championship slot created before 0065 has no link, so its DM has only the account zone.

`signup_question` / `signup_answer` keep working unchanged. The question is used for more than timezone — "what time of day do you want to play" — so removing it would cost admins a prompt they still need. Because the answer stays the DM's last rung, a tournament that never asked for a zone keeps the DM it has: the 2026 Community Tournament went into Swiss with 55 of its 63 seats carrying an answer and none carrying a zone, and every one of those lines still reads the way it did before 0055.

### Who can write a zone, and when

Three writers, and they do not overlap. A player writes their own account zone on `/account` (the row is anchored, so `/account#timezone` lands on it — an organiser's announcement links there). A registrant writes the seat's zone at signup, which needs `status=setup` **and** `signups_open=1`. An admin writes the seat's zone through `PatchSlotSchema.timezone` at any status, which is the only one of the three still available to a tournament already in `swiss`.

That third writer is why the admin rosters have a **Zone** column (`SlotTimezoneCell`, rendered by both the setup-phase Slots panel and `SwissStandings`). It does two jobs an organiser needs at once: it shows which seats have no zone yet — the list of players still to chase — and it is where a zone gets set for the ones who will not set their own. The column shows the *resolved* zone, because that is the value the DM will print, and says so when an occupant's account zone is outranking the seat's own: an admin who writes a seat zone and sees the row keep a different one has no other way to tell why.

The seat column stays the second rung for a reason worth stating: an admin-set seat zone is still a snapshot of whoever holds the seat when it is written, and a substitution does not clear it. The account-first read is what covers the substituted-and-linked case, which is every seat of the live tournament; a substituted seat whose new occupant has no account zone would report the departed player's, exactly as `signup_answer` does today.

## Operational checklist for first tournament

In rough order. Most are documented in [`cloud-deploy-plan.md`](./cloud-deploy-plan.md);
this is the tournament-specific addendum.

1. [ ] Apply migrations 0006–0010 to remote D1
       (`(cd cloud && npm run migrate:remote)`) — Open Work §2
2. [ ] Delete `ALLOWED_DISCORD_USERNAMES` prod secret — Open Work §1
3. [ ] Deploy worker + frontend (`./per-ankh prod deploy`)
4. [ ] Land timezone-capture issue #48 (helpful for admin's division
       assignments but not blocking)
5. [ ] Land issue #43 (account deletion + data export) — separate from
       tournament work
6. [ ] Walk a 4-slot mock tournament end-to-end on prod before opening
       signups (use throwaway Discord accounts)
7. [ ] Create the tournament via CLI:
       `./per-ankh admin tournament create <slug> "<name>" --maps "..."`
8. [ ] Grant admin to 4 operators
9. [ ] Admin pre-fills slots via `TournamentSettingsModal` on the
       tournament home page
10. [ ] Announce to players; they sign in to claim
11. [ ] Click **Start Tournament** from the settings modal; players
        upload saves to complete matches; Swiss rounds spawn
        automatically as prior rounds fill in. When the final round of
        every division is complete, the settings modal exposes
        **Transition to Championship**. Championship rounds also
        auto-spawn; the tournament auto-completes when the final match
        completes.
