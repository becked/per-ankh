---
name: fit-loop
description: >-
  Run fit reviews on a PR or the current branch in a loop until a review comes
  back clean. Each round, a fresh subagent reviews with the pr-review skill,
  this session fixes the findings, and the round is committed. In the third
  and last round, a second fresh subagent also checks the fixes. Use when the
  user types /fit-loop or asks to run the fit-review loop. Invoking it
  approves the per-round commits, one PR comment per round and the ux-review
  screenshots. It never pushes.
metadata:
  type: project
  depends-on: .claude/skills/pr-review/SKILL.md
---

# Fit-review loop

Each review round runs in a subagent that starts with no context. The reviewer is not anchored on earlier rounds, so the user doesn't need to clear context between reviews. It is told only which findings earlier rounds left, so that it doesn't raise them again. Fixes are made in this session. The loop stops when a review finds nothing that needs a fix: only soft findings, comment-only findings, PR-body findings and findings already on `origin/main`. It also stops when a finding needs the user's decision, or after three rounds.

## What invoking this skill approves

- One commit per round, on the current branch.
- One comment per round on the PR, when there is one. See [Round record](#round-record).
- `./per-ankh ux-review` in the first round's review subagent, when `pr-review` step 3 calls for a run and the dev server is already running.
- The edits that fix the round's findings.

It does not approve a push, creating or switching a branch, an amend, a rebase, starting the dev server, writes to local D1, or fixing soft findings and findings already on `origin/main`. The approval ends when the loop stops. The one exception is a stop to ask for a decision: the user's answer resumes the loop.

## Setup

The base remote is `upstream` when `git remote` lists it, and `origin` otherwise. In a contributor's fork clone, `origin` is their fork, and its `main` can be stale. `<remote>` below is the base remote. Where this skill says `origin/main`, read `<remote>/main`.

1. The argument is a PR number. With no argument, review the current branch against `<remote>/main`.
2. Check that `git status --porcelain` is empty. If it isn't, stop and list the dirty files. The loop's commits must hold only its own fixes.
3. With a PR number, run `gh pr view <n> --repo becked/per-ankh --json number,title,body,baseRefName,headRefName,headRefOid`. Check that HEAD is the PR head or descends from it: `git merge-base --is-ancestor <headRefOid> HEAD`. If it isn't, stop and name the branch to check out. Don't check it out.
4. Run `git fetch <remote>`. The base is `<remote>/<baseRefName>`, or `<remote>/main` with no PR.
5. Run the checks once on the starting commit and record which ones fail:

   ```bash
   timeout -k 10 240 npm run lint && timeout -k 10 240 npm run check              # frontend (repo root)
   (cd cloud && timeout -k 10 240 npm run typecheck && timeout -k 10 240 npm test)  # cloud Worker
   ```

   Run the cloud half even when the frontend half fails. A failure in this baseline is not the loop's. Each round compares against it. [Time limits](#time-limits) covers the `timeout` wrapper.
6. Find the ordinal for the first round. Look for commits since the base whose subject says `address the <ordinal> fit review`. The first round takes the next ordinal after the latest one. With none, it is `first`.
7. Start an empty settled list. It holds decisions the user makes during the loop. Also start an empty left list. It holds the findings that earlier rounds of this run left.
8. Find the PR the round records go to. With a PR number, it is that PR. With no argument, run `gh pr view --json number,state`; an open PR for the current branch is the one. With no open PR, no comment is posted, and each round record goes in this session's report instead.

## Time limits

Every lint, type-check and test run this session makes during the loop has a time limit. A test run that never exits otherwise holds the loop until the user steps in.

- Run each one in the foreground under `timeout -k 10 <seconds>`: 240 seconds for a full check, 60 seconds for a single test file. Run each half of the checks as its own Bash call, with the tool's timeout at 600000.
- The Bash tool's timeout is not the limit. When it expires, the command moves to the background and keeps running.
- Never start one with `run_in_background`. Never end a turn to wait for one.
- The review and fix-check subagents run none. Their prompts say so, because a subagent's run has no limit and this session waits on the subagent.
- Exit code 124 means the run hit the limit. Exit code 137 means it hit the limit, did not exit on the first signal and was killed 10 seconds later. Treat either as a failed check. Read the output for the test it names. If it names none, suspect the tests this round added or changed.
- Change something before running a command that hit the limit again. The same command hits it again.

On #547, a new test faked `setTimeout` and awaited a promise that never resolves. The Workers test runner died in the first seconds and `vitest` never exited. The session ran the same command again in the background and waited 25 minutes on it.

## Each round

Each round starts by noting the time with `date -u +%Y-%m-%dT%H:%M:%S`. The round record's Usage line counts this session's calls from that time. The first round notes it before setup step 1, so its usage includes the setup.

### 1. Review

Spawn a `general-purpose` subagent and wait for it. Don't pass it this session's reasoning, or the findings that earlier rounds fixed or dropped. It starts from the code. Note its agent id from the spawn result. When it finishes, note its duration: `duration_ms` in the `<usage>` block of its completion notification. The round record needs both. Its prompt says:

- Load the `pr-review` skill and follow its protocol in full.
- For protocol step 3 in the first round of this run, list the frontend files in the branch's diff with `git diff --name-only <base>...HEAD -- src/ tailwind.config.js`, where `<base>` is the base ref. Run it from the repo root. If it lists none, skip step 3. Otherwise make step 3's own checks before any run. They decide whether a run is called for, whether it takes `--page`, and whether a surface with no capture gets a finding. Report that finding whether or not a run happens. If they call for no run, don't run ux-review. If they call for a run, check the dev server first with `curl -s -o /dev/null -w '%{http_code}' http://localhost:1420`. If it answers, run ux-review as step 3 says. If it doesn't answer, make no run. Never start the dev server. In every later round, skip step 3: ux-review runs once per loop.
- Don't run the check block in `CONTRIBUTING.md` that the PR hygiene check names, or any other lint, type-check or test run. This session runs those checks under a time limit and reports their failures.
- The PR number, title and body, or the branch name. The base ref. When the base remote is `upstream`, also say that `origin/main` in `pr-review` means `upstream/main`.
- The SHAs and subjects of the branch's `address the <ordinal> fit review` commits. These are the fix commits that protocol step 2 reads first.
- The settled list, as decisions the user has made. Don't raise them again.
- The left list, as findings already known. Each item has `file:line`, the origin, the soft label and the problem. Don't raise them again.
- Read only. No edits, commits or local D1 writes.
- The output format below.

Each finding in the output has:

- `file:line`.
- Origin: `pr`, `fix` or `main`, as `pr-review` step 5 labels it.
- `soft: yes` or `soft: no`, as `pr-review` step 5 defines it.
- `decision: yes` or `decision: no`. A finding is a decision when its fix picks between user-visible behaviors, replaces or deletes a working mechanism, or changes the rendering approach. A finding whose fix matches an existing pattern, or follows a `CLAUDE.md` rule, is not. Extracting copies into one helper under rule 6 is not a decision.
- Full sentences: the problem, the evidence, then what to do.

The output ends with the page keys ux-review ran and the surfaces each run captured. If ux-review was skipped, it ends with "ux-review skipped: no frontend files in the diff", "ux-review skipped: no rendered change in the diff", "ux-review skipped: no capture shows the changed surface", "ux-review skipped: dev server not running" or "ux-review skipped: ran in the first round". If a run exited non-zero, it ends with "ux-review failed:", the page key and the error.

### 2. Triage

1. Verify each finding before acting on it. Open the cited file and line, and run the grep the finding depends on. Drop a finding the code doesn't support, and say why in the round report.
2. If every remaining finding is soft, has origin `main`, only changes a comment, or is about the PR body, stop. See [Stopping](#stopping). A finding only changes a comment when its fix touches comment text and no code, test, doc or config. The loop doesn't edit the PR body, so a PR-body finding goes on the worklist.
3. If a finding that is not soft and not `main` has `decision: yes`, stop and ask. Give each decision finding its options and a recommendation. List the other findings as the planned fixes. Fix nothing until the user answers. Add the answer to the settled list, then continue at step 3.

### 3. Fix

Fix each finding that is not soft and does not have origin `main`. That includes comment-only findings, since the round goes ahead for another finding. It excludes PR-body findings. Before moving to the next finding, check the fix:

- Grep for siblings of the changed pattern: other call sites, other writers and readers of the same field, other copies of the idiom. This is `pr-review` step 2, run at fix time.
- If the fix changes a behavior or a claim, grep for the old claim in code comments (the handler's header comment first), in `docs/api-reference.md` (the endpoint's entry and the rate-limit table), in `docs/tournament-rules.md`, and in the design docs under `docs/`.
- Check every case the changed rule covers, beyond the one the finding names. On #457, the sixth round hid a cancelled pick by treating every void pick as no pick. A forfeit is void too, so the fix also hid picks on forfeited matches.
- If the fix adds or changes a test, run that test file alone before the next finding: `(cd cloud && timeout -k 10 60 npx vitest run <file>)`. See [Time limits](#time-limits).

### 4. Fix check

Run the fix check only in the third round of this run. In the first and second rounds, go to step 5. The next round's review covers their fixes.

Spawn a second `general-purpose` subagent and wait for it. Note its agent id and duration, as in step 1. Its prompt says:

- Review only the uncommitted changes: `git diff`, plus untracked files from `git status --porcelain`.
- Which finding each change addresses.
- For each change, look for siblings left unchanged, docs and comments that still state the old behavior, and other cases of the same rule that the change breaks.
- Read only. No ux-review. No lint, type-check or test runs.
- The output format from step 1.

Verify its findings and fix them in this round, with the same triage rules. Don't run the fix check twice in one round. No review covers these fixes, because the loop stops after this round.

### 5. Checks

Run the checks from setup step 5. Fix any failure that is not in the baseline. If a new failure can't be fixed within the round's findings, stop and report it.

### 6. Commit

- Stage the changed files by name. Never `git add -A` or `git add .`.
- The subject follows the branch's existing commit subjects, with `address the <ordinal> fit review`. For example, `fix(predictions): address the seventh fit review`.
- The body has one paragraph per finding or group of related findings. Each says what was wrong and what changed. `git show -s 0ca5e036` is an example.
- If the round deleted a test, the body names it and says why.
- Follow the commit rules in `CLAUDE.md`. No trailers. Never `--no-verify`.

### 7. Next round

Add the round's left findings to the left list. Post the [round record](#round-record). In the third round of this run, its Loop line says the loop stopped at the round cap. Report the round in a few lines: the commit, the findings fixed, the findings dropped, and the soft and `main` findings left. Then start the next round at step 1. Stop after the third round of this run.

## Round record

Each round ends with one comment on the PR. It records what the commits don't: the findings that were dropped or left, what the round cost, and why the loop stopped. Without it, nothing can show later whether a round was worth running.

Post it when the round ends: in step 7, after the step 6 commit, or at the stop for a round that ends the loop. A stop to ask for a decision posts nothing. That round's record is posted when the round ends after the user's answer, and its Decisions line gives the answer. If the answer ends the loop, post the record then, with the Loop line "stopped, the user ended the loop at a decision".

Write the body to a file outside the repository and post it with `gh pr comment <n> --repo becked/per-ankh --body-file <file>`. Never edit or delete an earlier comment. If the post fails, say so in the round report and go on.

```markdown
## Fit review, round <n> (<ordinal>)

- Commit: `<sha>` <subject>, not pushed. Or: none.
- Review: <n> findings raised, <n> dropped on verification, <n> fixed, <n> left.
- Fix check: <n> findings raised, <n> dropped on verification, <n> fixed, <n> left.
- Fixed, by origin: <n> pr, <n> fix.
- Left: <n> soft, <n> main.
- Decisions: none. Or: each decision finding and the user's answer.
- Tests removed: none. Or: each test the round deleted, by file and name, and why.
- ux-review: ran, skipped with the reason, or failed.
- Baseline checks: all passed. Or: each check that failed on the starting commit, by name.
- Usage: review <calls> calls, <weighted> weighted tokens, <minutes> min. Fix check: <calls> calls, <weighted> weighted tokens, <minutes> min, or not run. This session: <calls> calls, <weighted> weighted tokens. Round: <weighted> weighted tokens.
- Loop: continues. Or: stopped, with the reason.

| Finding | From | Origin | Soft | Outcome |
| --- | --- | --- | --- | --- |
| `file:line` and the problem in one sentence | review or fix check | pr, fix or main | yes or no | fixed, fixed uncommitted, left, or dropped with the reason |
```

- The table has one row per finding either subagent raised, the dropped ones included. The counts in the list are counts of its rows. In the Left line, a finding that is soft and has origin `main` counts once, as main. A PR-body finding, and a comment-only finding left when the loop stops, count as soft.
- A round that stops at triage has no commit and no fix check. Write "none" and "not run".
- The first and second rounds have no fix check. Write "not run".
- A round that stops at the checks in step 5 has no commit, and its fixes are still uncommitted. Write "Commit: none, stopped at the checks", and give those findings the outcome "fixed uncommitted".
- Minutes are `duration_ms` divided by 60,000, to one decimal place. If the completion notification has no `<usage>` block, write "not reported" for the minutes. Don't estimate them.
- Calls and weighted tokens come from the transcripts. Run the command below when the round ends, with `START` set to the time the round started and the agent ids from the spawn results. It counts each API request once. Weighted tokens count an uncached input token as 1, a cache read as 0.1, a five-minute cache write as 1.25, a one-hour cache write as 2 and an output token as 5. The round's figure is the sum of the agents' figures.
- Don't use `subagent_tokens` from the `<usage>` block. It is the agent's context size at its last call, not what the agent used.
- If a transcript is missing, write "not reported" for that agent. Don't estimate it.
- The agent ids go in the command only, never in the comment.
- The commit is local until the user pushes, so the comment says "not pushed".
- The comment is public. It gives counts and code locations. It never quotes rows from a save or from D1 (`CLAUDE.md` rule 4).

```bash
F='[.[] | select(.type == "assistant" and .message.usage != null and .timestamp >= $since)] | unique_by(.requestId // .message.id) | map(.message.usage) | "\(length) calls, \(map((.input_tokens // 0) + 1.25 * (.cache_creation.ephemeral_5m_input_tokens // .cache_creation_input_tokens // 0) + 2 * (.cache_creation.ephemeral_1h_input_tokens // 0) + 0.1 * (.cache_read_input_tokens // 0) + 5 * (.output_tokens // 0)) | add // 0 | round) weighted tokens"'
T=$(echo ~/.claude/projects/*/"$CLAUDE_CODE_SESSION_ID".jsonl)
u() { if [ -f "$2" ]; then jq -rs --arg since "$1" "$F" "$2"; else echo "not reported"; fi; }
echo "this session: $(u "$START" "$T")"
for a in <review agent id> <fix-check agent id>; do
  echo "$a: $(u '' "${T%.jsonl}/subagents/agent-$a.jsonl")"
done
```

## Stopping

Post the [round record](#round-record) for the round that ended the loop, unless step 7 already posted it or the stop is to ask for a decision. Then report:

- Why the loop stopped: a clean review, a decision, the round cap, or a check failure.
- Each commit, by SHA and subject.
- Every finding left during the run, from the left list and the last round, as a worklist: soft findings, comment-only and PR-body findings, and findings with origin `main`. Each item has `file:line`, the problem and the suggested fix.
- The dropped findings, and why each was dropped.
- Baseline check failures, by name.
- Whether ux-review ran, was skipped and why, or failed in each round.
- The link to each round's comment, or that none was posted and why.
