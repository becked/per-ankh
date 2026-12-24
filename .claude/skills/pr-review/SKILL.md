---
name: pr-review
description: >-
  Review a contributor PR for fit with this repo's existing patterns — parallel
  surfaces, helper reuse, domain vocabulary, color/enum/null idioms, Svelte 5
  runes, server-authoritative values, shared-field guards, dead code. Use when
  asked to review a PR or diff, when tagged with @claude on a pull request, or
  when judging whether a change "fits" the codebase. Review correctness as you
  normally would; these checks are the addition, because contributions here
  consistently work and have tests yet still diverge from established patterns
  and miss sibling call sites. Reviews and reports — does not apply the fixes.
metadata:
  type: project
  rules: none of its own. Each check names the CLAUDE.md rule it tests.
---

# Reviewing a contributor PR for fit

Review correctness first, as you would any PR — bugs, broken edge cases, missing or wrong tests, security problems. Nothing here displaces that.

What this skill adds is the axis that gets skipped. Contributions here reliably *work and have tests*, and still need cleanup for **fit**: a second way to do something the repo already does, a value wired into one card but not its three siblings, a hardcoded hex where a helper exists. Fit defects survive a correctness pass by construction — the tests are green — so they need an explicit checklist or they don't get found. Every check below is written to be **verifiable against the diff**; if you can't point at a file and line, you don't have a finding.

This skill contains no rules of its own. The rules are in root `CLAUDE.md` § "Contributing — making PRs that merge cleanly" and § "Coding Standards", and in the nested `CLAUDE.md` files. Each check below names the rule it tests and says how to test the diff against it. A rule changes in the `CLAUDE.md` that holds it. This skill changes only when the way to check a rule changes.

## Protocol

1. **Read the whole diff first, then the surrounding code.** Correctness you can mostly judge from the diff; fit you cannot — it only shows up against what already exists. So once the correctness read is done, spend the rest of the pass in the files the diff *doesn't* touch.

2. **On a re-review, review the fix commits first.** When the branch has commits from after an earlier review, read those commits as a diff of their own and run the parallel-surface check on them. A fix is new code. On #400, two of the four findings in the third review came from earlier fix commits. Two shapes recur:
   - A commit corrects a claim in a comment. Grep `docs/` and the other comments for the same claim. A handler's header comment explains its endpoint. `docs/api-reference.md` states each endpoint's inputs, response, errors and limits, and its Notes keep only behavior a caller can observe. `cloud/src/routes-doc.test.ts` and `cloud/src/rate-limits-doc.test.ts` check only the headings and the rate-limit rows, so a stale entry fails nothing.
   - A commit adds a helper. Grep for the existing copies it replaces, as the reuse check below describes.

   The same grep is cheaper at fix time. When the findings are then fixed, run it for each fix before committing that fix.

3. **Look at the surface, not only the diff.** The design-system and copy defects — a heading a size off its neighbours, an off-palette grey, an icon slot that collapses when the glyph doesn't resolve, spacing that doesn't match the panel beside it — are invisible in a diff. With `./per-ankh dev` running, `./per-ankh ux-review --page <key>` captures one page of the app into `docs/ux-review/` (six breakpoints across an anonymous and a signed-in pass, local D1/R2/KV only, never production) and writes a `manifest.json` to triage from. The page keys are listed under `--page` in `./per-ankh ux-review --help`. Decide whether a run can show the change before making one:

   - **Does the diff change what renders?** A run is for a diff that changes markup, classes, styles or copy on a surface. A diff that moves code between modules, or changes logic with no visible result, needs no run. Skip this step.
   - **Which screen shows the change?** Name the surface the diff changes and the state it renders in, such as a results table that appears only after a query runs. Then find the capture record for that page in `scripts/ux-review/capture.ts`, and read the function that makes it. What the function does before the shot is the state the record shows. `captureSingle`, for example, loads the route and shoots it as first loaded. The record's `state` field names the viewer, such as `signed in`, and says nothing about what the page shows.
   - **A record shows it.** Run `./per-ankh ux-review --page <key>` for that page, once for each page the diff changes, and read the changed surface next to its siblings. Each run replaces the bundle, so read one page's bundle before the next run.
   - **No record shows it.** Don't run. A capture of the same page in another state shows nothing about the change. Report one finding that names the surface and the state, and the page key when the page has one. Cite the page's record in `scripts/ux-review/capture.ts`, or the `PageKey` type in `scripts/ux-review/types.ts` when the page has no record. Label its origin by the surface, as step 5 says: `origin/main` when the surface is already there, the PR when the diff adds it. Label it soft: no `CLAUDE.md` rule says a surface needs a capture.
   - **The diff changes what every page shows**, such as `tailwind.config.js` or an unscoped rule in `src/app.css`. Run `./per-ankh ux-review` once without `--page`. It walks a subset of routes, so confirm the diff's surface is in the bundle before leaning on it.

   A `--page` run exits non-zero when local D1 holds nothing for that page to show. A run that exits non-zero leaves the previous run's bundle in `docs/ux-review/`. After a failed run, don't read the bundle. Report the error instead.

4. **Grep before every negative claim.** "There's no existing helper for this", "this term isn't used elsewhere", "nothing else reads this field" — each is a claim about the whole repo, and each is wrong often enough to matter. Search the repo *and* `main` before asserting it (`CLAUDE.md` rule 12) — `origin/main` here; the contributor's fork clone calls the same branch `upstream/main`, so a claim checked against their `origin/main` was checked against a stale copy. An unverified negative is worse than a missed finding: it sends the contributor to rewrite working code.

5. **Report findings, not verdicts.** Cite `file:line` and state the concrete problem — for a fit finding, name the existing pattern it should match instead. Report correctness and fit findings in one list; the contributor shouldn't have to guess which pass produced what. Skip severity rankings and merge/don't-merge calls unless asked.

   Label each finding with where it came from: the PR's own commits, a later fix commit on the branch, or code already on `origin/main`. Confirm the label with `git log -S` or `git blame` against `origin/main`. Also label a finding as soft when it is a naming or consistency call that no `CLAUDE.md` rule covers. These labels record provenance, not severity. They let the reader see when only pre-existing and soft items remain.

6. **Judge alternatives on the app, not the diff.** When weighing whether a contributor's approach or the repo's existing one is better, use the tiebreakers in the "Underlying principles" paragraph of root `CLAUDE.md` § "Contributing — making PRs that merge cleanly".

7. **Batch the searches.** Each turn re-reads the whole conversation, so the number of turns sets the cost of a review. Collect the greps for one check, or for several checks, and run them in a single Bash call.

8. **Read the rules before the checks.** Read root `CLAUDE.md` § "Contributing — making PRs that merge cleanly" and § "Coding Standards". Then read the `CLAUDE.md` in each directory the diff touches and in each of its parent directories; [Where the subsystem rules live](#where-the-subsystem-rules-live) lists them. Read the files even when they seem to be in context already. A fit-loop review subagent or the `@claude` Action may not have loaded them, and the checks below name the rules without repeating them.

## The checks

Ordered by how often they actually fire here, not by the priority order in `CLAUDE.md`. "Rule N" means rule N of root `CLAUDE.md` § "Contributing — making PRs that merge cleanly". "Coding Standards" means that section of root `CLAUDE.md`.

- **Parallel surfaces.** Tests rule 5 and `src/CLAUDE.md` § Route skeletons. The single most-repeated defect. For each prop, badge, gate, field or value the diff adds, find the siblings from the accessor or component it goes through, with `git grep -n` on that name, and check that the diff updated each one. The finding is the sibling the diff left out, with its line. A route skeleton is a sibling of each file whose layout it copies: run `git grep -n 'Skeleton ('` over the changed files, and when the diff changes the layout under a match but not the skeleton that match names, that is a finding.

- **Design system.** Tests `src/CLAUDE.md` § Design system. The largest single bucket of fixup work here. Most of it does not show in a diff, so step 3 is the main way to find it. For each layout, panel, heading, disclosure, scroll container, segmented switch, tab bar, icon slot or profile link the diff adds, open the surface it sits next to. A finding is anything the diff adds that § Design system says not to do. Most findings are a shape that differs from that neighbour where § Design system names a shared component or constant for it. The neighbour decides: don't raise `Panel` and `PanelInset` against a surface whose neighbours don't use them. Four searches:
  - Grep the added lines for `scrollbar`. A `::-webkit-scrollbar` rule outside `src/app.css` is a finding, and so is a class or action that styles one container's scrollbar. `scrollbar-gutter: stable` is not a finding.
  - Compare each class string the diff adds with the constants in `src/lib/ui/classes.ts`. A string that copies one is a finding.
  - Check that each `SpriteIcon` the diff adds sits in a fixed-size wrapper.
  - Grep the added lines for `<svg`. For each match, check `SPRITE_MANIFEST` through `getSpritePath` for a game glyph. A hand-written SVG where the game ships a glyph is a finding.

- **Copy.** Tests `src/CLAUDE.md` § Copy and Coding Standards § TypeScript / Svelte. Read each user-visible string the diff adds or changes: headings, labels, captions, tooltips, empty states and confirm dialogs. For a heading or label, search `Reference/XML/Infos/text-ui.xml` for the game's own string. For each `formatEnum(` over a noun, and each inline `TABLE[x] ?? formatEnum(...)`, run `git grep -n 'TABLE\['` with that table's name to find a wrapper that already reads it. "No wrapper exists" and "`formatEnum()` is right for this noun" are both negative claims, so step 4 applies to them.

- **Game rules answered from the game.** Tests rule 3. For each yield, adjacency, activation or eligibility rule the diff models, find its citation and open the cited method in `Reference/Source/`. A rule with no citation, a citation with a line number but no method name, and a method that does not do what the code assumes are each a finding. For each save element the parser reads, compare its name with what the game's `writeGameXML` writes. `Reference/` is gitignored and often absent, and the `@claude` Action never has it. When you cannot open the file, the finding says the citation was not checked, and says whether the PR said the same.

- **Measured data claims.** Tests rule 4. Collect the claims about the data that the diff makes, in code, comments, tooltips, commit messages and the PR body. They hide in the shapes rule 4 lists, because none of those shapes reads like an assertion. For each claim, look for its count in the commit message. The claim without a count is the finding. For a guard or filter over a field, read the field's type before asking for a count: when the type already settles it, the guard itself is the finding. A commit message that quotes rows instead of a number is a finding.

- **Reuse before invent.** Tests rule 1, and the reuse rules in the nested `CLAUDE.md` of each directory the diff touches. For each new helper, component, class string or idiom in the diff, grep the repo and `origin/main` for an equivalent before accepting it. When the diff adds a helper that replaces an inline idiom, grep the repo for every remaining copy of the idiom. The finding lists the copies with a count and says which ones sit in files the diff touches. The reader then decides once whether to convert all of them or only some. Copies left without that decision come back in the next review as a second way to do the same thing. The example is #400's `pollUntil` (`cloud/test/helpers/poll.ts`), which shipped beside hand-written copies of its loop in other test files.

- **Project helpers over literals.** Tests rule 10 and `src/CLAUDE.md` § Colors. Grep the added lines with `grep -E '#[0-9a-fA-F]{3,8}\b'`. That one search finds bare hex, arbitrary-value classes such as `bg-[#35302b]`, and gray fallbacks written as hex. The `\b` keeps it from matching `{#each`. It still matches issue references such as `#143`, which are not findings. Grep them for `getChartColor(` too, and check each use against § Colors. A Tailwind default color family such as `amber-700` is not covered by any rule: `tailwind.config.js` only `extend`s `colors`, so those families stay available. Raise one as a soft finding that asks whether a token exists for it.

- **Domain vocabulary.** Tests rule 2. For each domain noun the diff introduces, grep the whole repo for the term and for its `Reference/XML` counterpart. A term that appears nowhere else is the finding. `building` for `improvement` is a known violation ([#143](https://github.com/becked/per-ankh/issues/143)): a use the diff adds is a finding, and an existing use is labelled as coming from `origin/main`.

- **Null handling by layer.** Tests Coding Standards § Null/Undefined handling. Grep the added lines for `||`, and check which layer each line is in before flagging it.

- **Svelte 5 runes.** Tests Coding Standards § Svelte 5 (runes). Grep the added lines for `export let`, `$:`, `createEventDispatcher` and `<slot`, and with `grep -E '\bon:[a-z]'` for event directives. That pattern also finds an `on:` that starts a tab-indented line, which is where Prettier puts most attributes. Each match in Svelte code is a finding. Read each `$effect` body the diff adds for a reactive value that is read only inside a conditional or after an early return. Read each store subscription the diff adds for one made outside an effect.

- **Extract, don't copy-paste.** Tests rule 6. Compare near-identical blocks within the diff, and against existing code. SQL fragments and label or format helpers are where this happens most. The finding is the pair, with both locations.

- **Server-authoritative values.** Tests rule 8. For each user-visible value the diff computes in the client, ask whether someone will copy it out of the page or expect it to stay fixed. The symptom is a value that renders differently depending on when the client last loaded.

- **Guards on every writer and reader.** Tests rule 9. For each shared field the diff writes or reads, grep for the field's other writers and readers, and check each one. A guard added to one path only is the finding.

- **Dead or speculative code.** Tests rule 7. Grep each new export, prop and parameter for a reader. For each new `eslint-disable`, remove it and run the linter on that file.

- **Lists and counts.** Tests the "Lists and counts" paragraph at the end of root `CLAUDE.md` § "Contributing — making PRs that merge cleanly". Read each comment and doc line the diff adds or changes for a list or count of things the code can add more of.

- **Markdown soft-wrap.** Tests Coding Standards § Documentation & Markdown. Read the diff of each `*.md` file for a paragraph broken across lines.

- **PR hygiene.** Tests rule 11. To check that the branch is rebased on current `main`, run `git fetch origin main:refs/remotes/origin/main`, then `git merge-base --is-ancestor origin/main <head>`. The fetch names the destination because a single-branch clone does not update `origin/main` otherwise. Exit status 0 means it is rebased. `<head>` is `HEAD` when you review the branch you have checked out, as `fit-loop` does. For a PR, run `git fetch origin pull/<N>/head:refs/remotes/pr/<N>` and use `pr/<N>`. In a fork clone, the remote is `upstream`, as step 4 says. In a shallow clone, add `--unshallow` to the first fetch, because the test reads the history back to the merge base. The `@claude` Action's checkout is shallow (`fetch-depth: 1`). Run the check block in `CONTRIBUTING.md`. When the diff touches them, also check these:
  - A new `cloud/migrations/` number: compare it with `origin/main` and with the other open PRs.
  - A new `scripts/bake-*.ts`: look for it in `bake:all` in `package.json` and in the `bake` skill.
  - A change under `src/lib/generated/`: it must come from a baker run. A hand-edit is a finding, because the next bake does not reproduce it. Where `Reference/` is present, run the narrowest `npm run bake:*` command (see the `bake` skill) and diff its output against the PR's.

## Where the subsystem rules live

Each of these directories has its own `CLAUDE.md`. Step 8 reads the ones that the diff touches.

- `src/` — the frontend: colors, the design system, route skeletons and copy.
- `cloud/src/` — the Worker, including the PII rules.
- `src/lib/tournament/` — tournament UI. Tournament mechanics are in `docs/tournament-rules.md` and the `tournament-rules` skill.
- `src/lib/game-detail/` — the game detail view.
