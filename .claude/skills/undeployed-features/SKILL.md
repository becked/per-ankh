---
name: undeployed-features
description: >-
  List the user-facing changes that are in `main` but not yet deployed, as short
  plain-language bullets. Use when the user asks what is undeployed, what is
  waiting to ship, what the next deploy will change for users, or for a
  plain-language summary of changes since the last deploy. Read-only, from local
  git and the merged PRs. NOT for deploying, or for writing `CHANGELOG.md` — use
  the `deploy` skill for those.
metadata:
  type: project
---
# Undeployed user-facing features

Report what users will notice after the next production deploy. Change nothing, and never run a `prod` or `staging` command for this, `prod status` included. The last `deploy/*` tag is the evidence for what is deployed.

## Gather

1. Fetch, then find the last deploy tag. `prod deploy` creates the tag locally and doesn't push it, so a clone that didn't run the deploy can have an old one. If the newest tag looks too old, say so in the answer.

   ```bash
   git fetch <remote> main --tags    # upstream in a fork clone, otherwise origin
   git describe --tags --abbrev=0 --match 'deploy/*' <remote>/main
   ```

2. List everything since the tag. Use the remote's `main`. If local `main` has unpushed commits, include them and say that they are unpushed.

   ```bash
   git log --first-parent --format='%h %ad %s%n%b' --date=short <tag>..<remote>/main
   git log --no-merges --format='%h %s' <tag>..<remote>/main
   git diff --stat <tag>..<remote>/main
   ```

   Some features are committed straight to `main` with no PR. The first-parent log shows those beside the merges.

3. Read the body of each merged PR: `gh pr view <n> -R becked/per-ankh --json title,body`.
4. Check each claim you plan to make against the code in `main`. A PR body can be older than the last commits on its branch, and a later PR can rename or remove what an earlier one added. Describe the end state.

## Choose

- Include anything a visitor, player, caster, tournament admin or Discord user can see or do differently. That includes changed numbers, renamed things, moved controls, changed limits and fixed bugs.
- Leave out refactors, tests, docs, skills, dependency updates, logging, and changes only the site operator sees.
- If a feature needs a manual step after the deploy before it works, such as a setting in another service or an admin command, say so under that feature. Look for a "Rollout" or "Deploy" section in the PR body.

## Write

- Start with one sentence that gives the date of the last deploy tag and says that you went by the tag and did not check the live site.
- Group short bullets under bold headers. Name each header for the part of the site, such as **Explore** or **Game page**. Put the biggest change first.
- One fact per bullet, in a full sentence with ordinary words. Say what the user sees or can do.
- Use the names the UI shows. Give an example where it helps, such as a question someone can now ask.
- Leave out PR numbers, commit hashes, file names, and names from the code. A command appears only if someone has to type it.
- Give limits that a user would run into, such as "network duels only".
- If something was renamed, give the old name once.
- If nothing user-facing is waiting, say that in one sentence.
- Stop after the last group. Don't add a recap, a priority, or an offer to deploy.

## Example

> These are in `main` but not in the last deploy tag, from December 22. I went by the tag and did not check the live site.
>
> **Explore**
> - There is a new "Duel opponent" filter and grouping. It covers network duels only.
> - You can ask questions such as "Who has beaten A?".
>
> **Tournament stats, Casters tab**
> - The leaderboard now counts only casts that have started. Upcoming casts no longer count.
