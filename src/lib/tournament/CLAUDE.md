# Tournament UI (`src/lib/tournament/`)

Bracket / standings / match components for the tournament subsystem, consumed mainly by routes under `src/routes/tournaments/` (`/[slug]`, `/guide`) — plus `UserTournamentsTab.svelte`, which the player profile (`/users/[user_id]`) mounts as its Tournaments tab. This is the most actively developed — and historically the highest-friction — area of the app. Most past contributions worked and had tests but needed cleanup for *fit*. Before adding a component, read root `CLAUDE.md` § "Contributing — making PRs that merge cleanly" and the section below.

## Fit before you write

- **Matchup / label formatting** ("A v B", `phaseLabel`, `bracketLabel`): these have been duplicated across `CastView`, the matches page, and `MatchPopover` with *different* missing-side fallbacks (`?` / `—` / `Bye`). Use the shared helper; if one doesn't exist yet for your case, add one and point all sites at it — don't paste a fourth copy.
- **Match numbers** fall under root rule 8, because an admin pastes them into Discord. A match number is assigned when the match is created and stays fixed for as long as its row exists. A deleted championship match frees its number, and the next match created can take it.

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
