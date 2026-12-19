---
name: doc-audit
description: >-
  Audit docs/ for staleness and accuracy, then propose a cleanup. Use when docs
  have drifted from the code, when someone asks "which docs can we trust?",
  before a release, or on a periodic cadence. Produces a validated verdict
  report (keep/caveat/archive/extract/delete per doc) grounded in the current
  code. The report goes to chat as a proposal, and approved actions ship as a
  PR whose body is the report. It never deletes, moves, or rewrites a doc
  without an explicit instruction. Covers docs/ only, not CLAUDE.md files or
  skills. Not for writing or editing a single doc (that's normal work); this is
  the whole-corpus triage-and-verify pass. Also reviews the cleanup PR before
  it merges, in rounds (step 7).
metadata:
  type: project
---

# Auditing docs/ for staleness

Stale docs are worse than missing docs: they read like current guidance and quietly steer decisions wrong. The goal of this skill is a **trustworthy `docs/`** — every doc either provably matches the code (authoritative), is clearly marked as a historical record, or is gone. The output is a verdict report. It goes to chat first, and then it becomes the body of the cleanup PR. This skill **proposes**. It does not change docs without an explicit instruction. It covers `docs/` only. `CLAUDE.md` files and skills are out of scope.

## The three-state model

Drive every verdict toward exactly one of these. There is no governed "just sitting in `docs/`" middle — that ungoverned middle is where staleness hides.

- **Authoritative** — linked from a `CLAUDE.md` (root or nested) or a skill, claims verified against code; may be used as guidance.
- **Historical** — carries a banner *and* lives in `docs/archive/`; a record, never instruction.
- **Deleted** — adds nothing a git archaeologist couldn't reconstruct.

## Verdict rubric

- **keep** — accurate, useful as current guidance.
- **caveat** — mostly accurate but a specific section is stale; fix it or add a banner on just that part. Name the exact stale claim.
- **archive** — accurate *historical record* (spec/plan/status/point-in-time review) that must not be read as current guidance. Move to `docs/archive/` with a banner.
- **extract** — mostly obsolete but holds a still-true nugget not recorded elsewhere; lift the nugget into `CLAUDE.md` or an authoritative doc, then archive/delete the rest. Name the nugget.
- **delete** — adds nothing beyond git history.

`keep`/`caveat` → authoritative; `archive` → historical; `extract` → salvage then move; `delete` → gone.

## Protocol

The process is **two-phase on purpose**: a triage fan-out that assigns verdicts, then an independent validation pass that re-checks every load-bearing claim against code. Phase 2 is not optional — triage agents are good at classifying but reliably over-confident on specifics (file:line citations, "X doesn't exist" claims).

1. **Inventory (mechanical).** Enumerate every prose/spec doc under `docs/` (`.md`, `.html`). For each, capture: last-git-touch date (`git log -1 --format=%ai -- <f>`), inbound-reference count (how many files in the repo mention its basename), and which files link it among the root `CLAUDE.md`, the nested `CLAUDE.md` files, and `.claude/skills/*/SKILL.md`. Those links define the **blessed/authoritative set**. Cluster the docs by subsystem or era so each can be handed to one triage agent.

2. **Triage fan-out.** Dispatch one agent per cluster (parallel). Give each the rubric, the three-state model, the doc kinds, and the current-state facts an agent won't infer (see "Project context" below). Require a verdict per doc with: its doc kind, rationale, the specific stale/contradicted claims with code `file:line` evidence, and a concrete recommended action. Scrutinize the **blessed set hardest** — a stale authoritative doc is the most dangerous kind, and the allowlist is *not* self-verifying.

3. **Validate every load-bearing claim (do this yourself, not via more agents).** For each verdict, re-check the claims that would *flip it* if wrong — re-grep/re-read against the actual code and quote the real line. Apply a sliding bar:
   - **delete** and **authoritative-doc changes** get the strictest bar — confirm the content is truly reconstructible-from-git-only and the cited replacements exist.
   - **archive** is non-destructive but still verify the doc is genuinely dead (heavy dead-stack references) and that any "surviving remnant" it points at still exists.
   - A claim that survives is **CONFIRMED**; one you can't fully trace is **plausible** (say so, don't assert); a refuted claim corrects the verdict.
   - **Check the live value, not a nearby comment, stamp, or doc sentence** — comments and version stamps drift independently of what they describe.
   - Track this with a task list (one task per verdict-risk bucket: deletes, blessed-doc demotions, the open-finding extractions, caveats, archives, keeps).

4. **Extract before archiving reviews — and mind disclosure.** Security/code-review artifacts mix *still-open* findings with since-fixed ones; verify each against code first, then route by sensitivity **and repo visibility**:
   - **Security findings on a public repo** must not live in a committed doc, a public issue, or the audit PR body. All three disclose. Move them to **private** GitHub security advisories (repo → Security → Advisories; or `gh api --method POST /repos/<owner>/<repo>/security-advisories` with a `summary`/`description`/`severity`/`vulnerabilities` payload) and **remove the review docs from HEAD** — archiving in-tree still discloses. Git history retains them, so the durable fix is closing the findings, not rewriting history.
   - **Quality/a11y findings** → public issues.
   - On a **private** repo, a tracked issue is fine for everything.

5. **Report in chat, then stop.** Give the report in chat. It holds the verdict summary table, per-bucket verdict lists with validation status, the validation outcome (what got corrected), cross-cutting findings, and a recommended cleanup sequence. Do not write it to a file. Moving, deleting and rewriting docs, and editing a link in a `CLAUDE.md` or skill, are separate actions. Each needs its own explicit go-ahead.

6. **Ship the approved actions as a PR.** Apply the actions the user approves on a branch. Open a PR whose body is the report, with each verdict marked as applied or left out. Creating the branch, committing, pushing and opening the PR each need their own explicit go-ahead. The PR body is public, so **do not put a `file:line` security-findings roadmap in it**. Route those findings to private advisories per step 4, and mention them only in general terms.

7. **Review the cleanup PR before it merges.** The `pr-review` skill is built for code diffs. A cleanup PR's risk is elsewhere: new sentences that don't match the code, moved text that changed in transit, removed text that held the only record of a fact, and links that broke. Review in rounds. Stop when a round finds nothing, or after the fifth round. Each round reports findings and fixes nothing.
   - **Re-review rounds start with the fix commits.** Find the earlier rounds' findings, usually in PR comments. Read the commits made since the last round as a diff of their own. Confirm each fix holds, and grep `docs/` and code comments for siblings of each corrected claim. Don't report an earlier finding again unless its fix failed.
   - **Mechanical checks.** Script these and run them every round:
     - A split's archive file holds the removed text unchanged. Every line removed from the live doc, except the pointer that replaces it, appears in the archive file. A renamed doc changes only its banner and its links (`git diff -M --word-diff origin/main...HEAD -- <file>`).
     - Every relative link and anchor resolves in `docs/`, the `CLAUDE.md` files and `.claude/skills/`. Every section number that code, tests, skills or other docs cite (`cloud-deploy-plan.md` §3.2, and the like) still exists in the doc it names. Every doc path in a code comment exists.
     - The diff and the PR body carry no real-format ids: 17–19-digit Discord ids, `7656119…` SteamIDs, emails, real usernames.
     - `cloud/src/routes-doc.test.ts` and `cloud/src/shared-cache-routes.test.ts` pass.
   - **Claim verification of added text.** Use fresh agents that wrote none of the text, one per doc cluster. Give each the added lines of its docs (`git diff --word-diff`), the evidence standard from step 3, and the PR body's "Left out" list as exclusions. Don't give it the audit's conclusions. It checks every new factual sentence against the live code, a save in `test-data/saves/`, or `Reference/Source`. Validate what it returns yourself, as in step 3, before you report it. Blessed docs and the save-format reference come first.
   - **Removed text.** Soft-wrap reflow and moves inflate the diff, so read removals with `--word-diff`. For each passage removed for good, confirm it was false or now lives somewhere else, and name where.
   - **Prose.** New text follows the writing rules in the user's `CLAUDE.md` and is soft-wrapped.
   - **Report.** Give findings as a worklist the user fixes. Each finding is a full sentence that states the problem, then the evidence (`file:line`, quoted), then what to do. Label each one as found this round, or as an earlier finding whose fix failed. List the blessed-doc changes separately for the user to read themselves. Those docs steer future work. If the user asks, post the round's findings as one PR comment, so the next round can read them.

## Project context to hand triage agents

These are the facts an agent won't infer from a doc alone.

- **The pre-rewrite stack is gone.** The app was a Tauri desktop app (Rust + DuckDB) and is now a SvelteKit + Cloudflare Worker web app. Outside `docs/archive/`, any mention of `src-tauri/`, `*.rs`, DuckDB, SQL entity tables, or `match_id` composite keys is stale.
- **The blessed set is every doc linked from a `CLAUDE.md` or a skill.** That means the root `CLAUDE.md` "Key docs" list, the nested `CLAUDE.md` files, and `.claude/skills/*/SKILL.md`. Re-verify each of those links every audit.
- **Save-file *format* knowledge is durable** even when its surrounding implementation is dead — the XML format didn't change because the parser was rewritten to TypeScript (`src/lib/parser/`). Lean `caveat`/`keep` on the format catalog, `archive` on the DuckDB/Rust framing around it.
- **`docs/ux-review/` is generated output, not prose.** `./per-ankh ux-review` (`scripts/ux-review/`) writes it, and git ignores it. A local copy is regenerable, so it is never "stale".
- **The banner convention already works.** Docs that self-banner as historical are the easiest to adjudicate. A doc with a historical banner that sits outside `docs/archive/` is only half archived. Its verdict is `archive`, which moves it.

### Doc kinds

Most docs outside `docs/archive/` are one of these kinds. Classify each doc, then apply its kind's test.

- **Unbuilt design.** A spec for a feature that isn't built yet, marked by a status line such as "design, not built." Keep it while the feature is still planned. Check whether any part has been built since. If so, the status line is stale, and the verdict is `caveat`. If the feature was dropped, the verdict is `archive` or `delete`.
- **Design record for a shipped feature.** Keep it when it holds reasoning nothing else records: rejected alternatives, measured baselines, sizing queries. `docs/global-stats-design.md` is the reference example. Its plan text stays intact, and a **Built:** note marks each place the build differed from the plan. A design record that follows this convention is `keep`, even though its feature shipped. If the build differed and no **Built:** note says so, the verdict is `caveat`, naming the divergence. A design doc that holds no such reasoning is `extract`: move its as-built facts into the authoritative doc for that area, then archive the rest.
- **Work order or checklist.** A sequenced plan or a deploy checklist. It is finished when its work is done. Then the verdict is `delete` or `archive`, and any open items become issues.
- **Point-in-time package or review.** A design brief, a screenshot package, or a review. Archive it once the work it fed is done.

A doc that fits none of these kinds is judged on the rubric alone.
