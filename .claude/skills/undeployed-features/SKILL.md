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
- If a feature won't work until someone does a manual step, such as a setting in another service or an admin command, name the step in one bullet under that feature. Look for a "Rollout" or "Deploy" section in the PR body. Leave out other deploy notes, such as pre-deploy checks and brief errors during the deploy.

## Write

- Start with one sentence that gives the date of the last deploy tag and says that you went by the tag and did not check the live site.
- Group short bullets under bold headers. Name each header for the part of the site, such as **Explore** or **Game page**. Put the biggest change first.
- Use one to four bullets per feature and one or two short sentences per bullet. The whole list should take under a minute to read.
- Use full sentences with ordinary words. Say what changed. Leave out how it works, edge cases, and anything that stays the same.
- Use the names the UI shows. Give an example where it helps, such as a question someone can now ask.
- Leave out PR numbers, commit hashes, file names, and names from the code. A command appears only if someone has to type it.
- Give a limit only if most people using the feature will run into it, such as "network duels only".
- If something was renamed, give the old name once.
- If nothing user-facing is waiting, say that in one sentence.
- Stop after the last group. Don't add a recap, a priority, or an offer to deploy.

## Example

Match this length and level of detail.

> These are in `main` but not in the last deploy tag, from December 22. I went by the tag and did not check the live site.
>
> **Discord**
> - You can type `/per-ankh ask` and a stats question in the Discord server.
> - The bot replies in the channel with a chart of up to 10 rows and a button that opens the result in Explore.
> - The person asking needs a Per-Ankh account.
> - This won't work from the deploy alone. You also need to set the Interactions Endpoint URL in Discord and run `./per-ankh admin discord-commands`.
>
> **Articles (was Guides)**
> - Guides are now called articles across the site. Old guide links redirect to the new addresses.
> - An article link shared in Discord shows its own image with the title, excerpt, author and date.
> - Article excerpts no longer include headings or tables.
>
> **Explore**
> - There is a new "Duel opponent" filter and grouping. It covers network duels only.
> - You can ask questions such as "What is A's record against B?" or "Who has beaten A?".
> - More games are credited to the right player, so some player counts will change.
>
> **Tournament stats, Casters tab**
> - There is a new "Casts by week" heatmap below the leaderboard.
> - The leaderboard now counts only casts that have started. Upcoming casts and casts with no time no longer count.
>
> **Game page**
> - The rename pencil is now next to the game's name.
> - The header buttons have restyled tooltips that match the map's.
