# CLAUDE.md

Guidance for Claude Code (claude.ai/code) working in this repository — including external contributors' Claude Code. Read the **Guardrails** and **Contributing** sections before making changes; they're what keep a PR easy to merge.

Domain-specific detail lives in **nested `CLAUDE.md` files** (loaded automatically when you work in that directory) and in **skills** (loaded on demand). See [Key docs & skills](#key-docs--skills). Keep this root file small.

## Guardrails

- **Never touch prod or staging by default.** Never run any `prod`, `staging`, or `--remote` command — or any direct `wrangler`/`npx wrangler` call against a live Worker/D1/R2/KV, including read-only ones like `preflight`, `status`, and `smoke` — unless the user's current message explicitly names that exact command. Anything touching `prod`, `staging`, or `--remote` is off-limits by default; ask first. These authenticate against the user's Cloudflare account (a 1Password prompt on this machine) and can hit live resources even when nominally read-only. Local (`--local`, `.wrangler` state) is fine.
- **Never deploy unprompted.** Deploys happen only on a specific ask. The `deploy` skill covers the runbook.
- **PII never leaves its lane.** `online_id` is stripped from the share blob for anonymous viewers. That is a property of the blob read only: `GET /v1/games/:id/download` serves the ZIP, `online_id` included, to any signed-in user once a game is public. For anyone but the owner, the download blanks each `<Player>`'s `Email`, and only that. `discord_id`/`username` live only in D1 metadata, never in the blob. The tournaments' Discord posts also send players' `discord_id`s to Discord, as mentions in the Old World server. Details in `cloud/src/CLAUDE.md`.

## Project Overview

Per-Ankh is a web app at <https://per-ankh.app> for analyzing Old World save files. Saves are parsed in the browser, persisted to Cloudflare, and visualized through interactive charts and a hex-tile map. It also hosts **tournaments** — a Swiss-into-championship competition system — the largest, most active subsystem (see [Tournament subsystem](#tournament-subsystem)).

## Environment

A web app deployed to Cloudflare. There is no desktop runtime, no DuckDB, no Rust — assume browser semantics for the frontend and Cloudflare Worker semantics for the API.

The `./per-ankh` script at repo root is the project CLI (`scripts/per-ankh.ts`):

- `./per-ankh dev` — spawns SvelteKit dev (:1420) and Wrangler dev (:8787) together. (The `run` skill can drive the app for you.)
- `./per-ankh admin` — operator CLI for the live app → **`admin-cli` skill**.
- `./per-ankh prod` / `./per-ankh staging` — deploy runbook automation → **`deploy` skill**.
- `./per-ankh backup [--local]` — snapshots D1. **Defaults to remote/production** (operator-run, gated — see Guardrails); `--local` exports dev state.

## Contributing — making PRs that merge cleanly

Past contributions consistently *worked and had tests* but needed cleanup for **fit**: they built in isolation from the repo's existing patterns and parallel surfaces. `main` throughout means `becked/per-ankh`'s `main` — `upstream/main` in the fork clone [`CONTRIBUTING.md`](CONTRIBUTING.md#fork-and-pr-workflow) sets up, where `origin` is your own fork. Follow these, in priority order:

1. **Reuse before you invent.** Grep the whole repo (and `main`) for an existing helper, component, or idiom before writing a new one — don't add a second or third way to do the same thing. Examples already present: `copyToClipboard` (`$lib/utils/clipboard`), `toRgba` (`$lib/utils/color`), `getSeriesColor`/`getNationChartColor`/`getChartColor` (`$lib/config`), `formatEnum` (`$lib/utils/formatting`), `goto(resolve(...))` for URL sync, and an annotate-then-filter idiom for request shaping.
2. **Speak the game's vocabulary.** Name domain things what Old World names them — `Reference/XML` (baked into `src/lib/generated/`) is the authority, and a term that appears nowhere else in the repo is a red flag.
3. **Answer game rules from the game.** `Reference/XML` names things; `Reference/Source` — the game's own C# — decides what they *do*. Before modelling a yield, adjacency, activation or eligibility rule, read the method that computes it and cite it by **method and line** — `Tile.getActiveImprovement` (`Tile.cs:5167`), the form `src/lib/parser/parsers/tiles.ts:30` and `src/lib/game-detail/science-techs.ts:326` already use. A bare line number is pinned to one game build and moves on the next patch; the method name is what survives it. The same goes for a save element: read it under the name the game's `writeGameXML` actually writes, not the name the field carries here. A rule inferred from XML tag names instead is a defect that ships green: `<Pillaged/>` and `<ImprovementBuildTurnsLeft>` were read under names the game never writes, and an unfinished improvement paid its neighbours a bonus `getActiveImprovement` denies it. Note that `Reference/` is gitignored (`.gitignore:82`) and usually a symlink into a local game install, and that `OLD_WORLD_REFERENCE_DIR` resolves `Reference/XML` for the bakers but nothing for `Source` — so a checkout without it, the `@claude` Action included, cannot run this check: say in the PR which rule went uncited and leave the citation to review, rather than inferring the rule from tag names.
4. **Measure claims about the data.** A join or match key, a filter predicate, an aggregate that picks between rows, and any sentence in a comment, tooltip or PR body about what saves and the database contain — count it first, and put the count in the commit message. A column the PR itself introduces has nothing to count yet — what gets measured there is the claim about the *source* it is derived from. Count against `test-data/saves/` (see its README) or your own local D1, snapshotted by `./per-ankh backup --local` and queried as the `.sqlite` it writes; remote snapshots are operator-only. Corollary: never a guard, filter, or caveat the data can't support — which is settled by reading the type rather than by counting, because `PlayerLaw.law` (`src/lib/types/PlayerLaw.ts`) is non-nullable and the character-trait `removedTurn` (`src/lib/parser/parsers/character-data.ts`) is hardcoded `null`, so an "active only" filter over either enforces nothing while promising something real. Two limits on the count itself: stored blobs were written by older parsers, so "never null across the corpus" is a claim about the current `PARSER_VERSION` and not about what D1 holds; and both sources carry PII — other players' names and `online_id` in a save, `email` in `users` — so what travels into a commit message is the number, never the rows. Where the blob genuinely can't answer, say so where the number is, the way `TechsTab`'s uncertain rows do (`UNCERTAIN_NOTE`) — a row or a band next to the value, not a chart subtitle, which is explanatory text that gets removed again.
5. **Wire all N parallel surfaces.** When a prop/badge/gate/value lives on multiple sibling call sites or cards, update **every** one — uneven coverage is the single most-repeated defect, and `svelte-check` won't find it for you: sibling surfaces read shared rows through structural subset types, so a field you forgot to thread is a narrower type, not an error. Enumerate the siblings from the accessor, not from a directory listing. The surfaces that render a nation, for example, are the callers of `matchSlotNation`: `git grep -n 'matchSlotNation('` finds them. The per-surface `*Like` subset types in `src/lib/tournament/match-occupant.ts` are the record of what each one reads.
6. **Extract, don't copy-paste.** Duplicated SQL fragments and label/format helpers drift into divergent fallbacks and dropped guards. One shared helper.
7. **No dead or speculative code.** No exported API without a consumer, no unused params/props/branches, no no-op `eslint-disable`. But a shared helper or a new component prop ships in the same PR as its first call site — splitting them makes the first PR speculative and the second one a revert.
8. **Authoritative, user-visible values are persisted server-side**, not computed client-side per render.
9. **Guards apply to every writer/reader of a shared field** — CAS/`_rev` on all writers, rate-limit budget recorded by all readers.
10. **Use project helpers over literals** — series-color / enum / color helpers; the null-handling operators below. Never a hardcoded hex or a gray fallback where a helper exists.
11. **PR hygiene.** Keep PRs small and split by risk profile; rebase on current `main` (a stale branch fails a since-tightened lint); run the checks in [`CONTRIBUTING.md`](CONTRIBUTING.md#fork-and-pr-workflow) — that block is the one list, and the only one that includes `cloud`'s type check. When the change touches them, also: a `cloud/migrations/` number nobody else has claimed (rebasing is what collides them); a new `scripts/bake-*.ts` recorded in the `bake` skill, and wired into `bake:all` in run order unless it is meant to be run by hand — membership doesn't follow from what a baker reads (`bake:atlas-pool` needs an owtournamentatlas checkout and is in `bake:all`; `bake:owtt` needs one of its own and isn't), so record the choice either way; and `src/lib/generated/` reproducing byte-for-byte after a re-bake, which means running your baker and `bake:finalize` against a complete `.bake/` sidecar set — `.bake/` is gitignored, and a missing data sidecar makes `finalize` emit an *empty* table rather than fail.
12. **Verify before you claim.** Don't assert a convention exists — or doesn't — from partial reading. Grep the whole repo and `main` first.

Underlying principles: **optimize for the app, not developer time** (evaluate options on consistency, conceptual coherence, fewer special cases — never on "less work" or "smaller diff"); **YAGNI**; **DRY**; **atomic commits** (one logical change each, pragmatically); **comments explain WHY** (the code shows what).

**Lists and counts.** Don't list or count things the code can add more of, such as callers, readers, writers, the screens that use a component, name wrappers, or bakers. Write the rule that applies to all of them instead. If a reader needs to find them, say how to search for them. An example is fine if the text marks it as an example ("such as"). A comment may name one dependency when that explains a constraint, but it must not claim to list all of them. This rule does not apply to a doc whose purpose is the list, such as the commands in the `admin-cli` skill or the routes in `docs/api-reference.md`.

## Reviewing contributor PRs

Review correctness as normal, then check **fit** — contributions here work and have tests, and still diverge from established patterns or miss sibling call sites. Fit defects pass a correctness review by construction, so they need explicit checks: those, and how to run them against a diff, live in the **`pr-review` skill**; the section above is the policy they test against.

## Coding Standards

**Documentation & Markdown.** Prose in Markdown (`*.md`, including `docs/`) is **soft-wrapped: one paragraph per line.** Never hard-wrap prose to a fixed column width — that's a code convention and wrong for prose. Lists/table rows still break per item; fenced code keeps its own formatting. (Prettier is disabled for `*.md`/`docs/`, so nothing reflows these — don't introduce the wrapping.)

**TypeScript / Svelte.** Display backend enums with `formatEnum()` from `$lib/utils/formatting`, except where a baked display name exists. Then read the name through the wrapper that already does the lookup. `src/CLAUDE.md` § Copy says how to find it.

**Svelte 5 (runes).** Runes throughout — don't mix Svelte 4 patterns (they compile but cause silent rendering failures).

```typescript
let count = $state(0);
let doubled = $derived(count * 2);
let { name, age = 0 }: { name: string; age?: number } = $props();
$effect(() => { console.log("count changed:", count); });
```

`$effect` only tracks values it actually **reads at runtime** — read reactive values unconditionally if you want them tracked even when an early-return branch is taken:

```typescript
// Correct — both `chart` and `option` read every run.
$effect(() => { const o = option; if (chart && o) chart.setOption(o); });
// Bug — `option` is only read when `chart` is truthy; if chart starts null,
// `option` is never tracked, so updates to it don't rerun the effect.
$effect(() => { if (chart) chart.setOption(option); });
```

For stores, convert to `$state` and subscribe **inside an effect** (returning the unsubscribe), not at module top level — top-level subscription breaks component init.

**Null/Undefined handling.** Domain/data layer (strict): `??` for null/undefined, `!= null` when `0`/`""` are valid; **never** `||` for data computation. UI rendering (pragmatic): `||` is fine for display fallbacks (`{game.name || "Unknown Game"}`).

**API layer.** All Worker calls go through `src/lib/api-cloud.ts` (`cloudApi`) — a thin fetch wrapper handling auth, JSON parsing, and typed error classes (`UnauthorizedError`, …). Add endpoints by extending the `cloudApi` object; keep request/response types adjacent to the function.

## Tournament subsystem

A Swiss-into-championship competition system layered on the save-analysis core — the largest, most active area. Lifecycle: `setup → swiss → championship → complete` (config locks after `setup`).

**Rules & mechanics** — Swiss pairing, byes, divisions/sizing, advancement, tiebreakers, championship bracket, maps, reporting, withdrawals — are documented in `docs/tournament-rules.md` (the source of truth) and the `tournament-rules` skill. Our Swiss differs from generic Swiss; answer from the doc, not from general knowledge. Keep the doc in sync with the engine; **code wins on conflict.** As-built history: `docs/tournament-implementation-notes.md`.

## Commit Messages

Conventional commits: `feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `perf:`, `chore:`. Do **not** add `🤖 Generated with …` or `Co-Authored-By: Claude …` trailers.

## Key docs & skills

Authoritative references in `docs/` (it also holds historical analyses — trust these):

- `docs/tournament-rules.md` — tournament rules & mechanics (source of truth).
- `docs/tournament-implementation-notes.md` — tournament as-built record (design history archived at `docs/archive/tournament-feature-spec.md`).
- `docs/api-reference.md` — the Worker's HTTP API: base URLs, every endpoint, auth, response shapes.
- `docs/cloud-deploy-plan.md` — deploy runbook (the `deploy` skill automates it).
- `docs/security-events.md` — `security_events` tee + Skiff drain (dedicated `SECURITY_DB`, retention).
- `docs/dev-login.md` — local Discord-free auth bypass.
- `docs/reference/color-scheme.md` — chart/UI color reference.

**Nested `CLAUDE.md`** (loaded when you work there): `src/` (frontend UI — colors, design system, copy), `cloud/src/` (Worker), `src/lib/tournament/` (tournament UI), `src/lib/game-detail/` (game detail view).
