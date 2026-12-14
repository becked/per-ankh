# Tournament UI (`src/lib/tournament/`)

Bracket / standings / match components for the tournament subsystem, consumed mainly by routes under `src/routes/tournaments/` (`/[slug]`, `/guide`) — plus `UserTournamentsTab.svelte`, which the player profile (`/users/[user_id]`) mounts as its Tournaments tab. This is the most actively developed — and historically the highest-friction — area of the app. Most past contributions worked and had tests but needed cleanup for *fit*. Read the rules below before adding a component.

## Fit before you write

- **Reuse the existing helper — grep first, don't re-inline.** This directory already has one way to do most things:
  - Copy-to-clipboard: `copyToClipboard` from `$lib/utils/clipboard` (don't hand-roll a `$state` flag + `setTimeout` + "Copied!" swap per button).
  - Series colors: `getSeriesColor(i)` from `$lib/config` — one per row on a chart whose categories have to be told apart. Nation colors: `getNationChartColor(nation, i)`, which falls back to the `getChartColor(i)` ramp. Never a `?? '#888888'` gray literal.
  - Color + alpha: `toRgba(color, alpha)` from `$lib/utils/color` — don't add a third alpha mechanism.
  - Enum display: `formatEnum()` from `$lib/utils/formatting` — except where a baked display name exists, which is what `nationName` / `characterName` / `cognomenName` (same module) and `techName` / `improvementDisplayName` / `projectDisplayName` (`$lib/game-detail/helpers`) are for. A fresh inline `TABLE[x] ?? formatEnum(x, ...)` is the fourth copy.
  - URL sync: `goto(resolve(...))` — the app navigates this way everywhere; don't introduce shallow `replaceState`.
  - Matchup / label formatting ("A v B", `phaseLabel`, `bracketLabel`): these have been duplicated across `CastView`, the matches page, and `MatchPopover` with *different* missing-side fallbacks (`?` / `—` / `Bye`). Use the shared helper; if one doesn't exist yet for your case, add one and point all sites at it — don't paste a fourth copy.
- **Wire all N parallel surfaces.** The most-repeated defect here was uneven coverage: a prop passed by only 1 of 3 `MatchPopover` call sites; a "Match N" badge on Swiss cards but not championship cards; a gate on one block but not its sibling. When a prop/badge/gate/value lives on multiple sibling surfaces, update **every** one.
- **Authoritative, user-visible handles are persisted server-side, not computed client-side per render.** A value an admin pastes into Discord (e.g. a match number) must come from the DB and stay fixed for as long as its row exists — not recomputed per render where "it must never change" is only a comment. A match number is assigned when the match is created. A deleted championship match frees its number, and the next match created can take it.
## Investigating tournament data locally

Prefer the project CLI over raw wrangler: `./per-ankh admin --local tournament show <slug>` (and `list`, plus `seed` to build a fixture). For ad-hoc queries the CLI doesn't cover, the local D1 is fine to read directly (**local only** — `--remote` is prod and gated). A tournament URL is `/tournaments/<slug>` — the path segment is the `slug`, not `tournament_id`:

```bash
DB="per-ankh-share-index"
# slug → tournament_id + map_pool
npx wrangler d1 execute $DB --local --command \
  "SELECT tournament_id, slug, status, map_pool FROM tournaments WHERE slug='<slug>';"
# matches by round, with maps and outcomes
npx wrangler d1 execute $DB --local --command \
  "SELECT r.round_number, r.division, m.match_index, m.slot_a_id, m.slot_b_id,
          m.map_pool_id, m.map_script, m.status, m.winner_slot_id
   FROM tournament_matches m JOIN tournament_rounds r ON m.round_id=r.round_id
   WHERE r.tournament_id='<id>' ORDER BY r.division, r.round_number, m.match_index;"
# slot_id → player
npx wrangler d1 execute $DB --local --command \
  "SELECT slot_id, division, swiss_seed, discord_username FROM tournament_slots
   WHERE tournament_id='<id>' AND phase='swiss' ORDER BY division, swiss_seed;"
```

**Setup-gate 404 gotcha:** `public.ts` (`setupGated`) hides setup-phase tournaments with signups closed from non-admins — this is why a freshly-seeded tournament can "404 unexpectedly" in local dev. To act as a specific account (slot claims, admin), use the local Discord-free login bypass — see `docs/dev-login.md` — or `./per-ankh admin --local dev-login`.
