# Championship predictions — proposal

Status: **proposal, not built.** Written 2026-12-10 for feedback before any code. Nothing here exists in the app yet.

## The idea

Anyone signed in to Per-Ankh can predict the championship bracket, whether or not they played in the tournament: who wins each match, and who wins the whole tournament. Correct predictions earn points, and a leaderboard shows who is best at predicting. There is no money involved, real or pretend. It is just for fun.

It is optional. Predictions sit behind their own **Predictions** tab on the bracket, so anyone who doesn't care about them, including the players, never has to see them.

## How you play

You make two kinds of prediction.

**1. Match picks.** For each championship match, pick the player you think will win. Later rounds are worth more:

| Round | Matches | Points per correct pick | Round total |
|---|---|---|---|
| Round of 32 | 16 | 1 | 16 |
| Round of 16 | 8 | 2 | 16 |
| Quarterfinals | 4 | 4 | 16 |
| Semifinals | 2 | 8 | 16 |
| Final | 1 | 16 | 16 |

Every round is worth the same 16 points in total, so calling the Final matters as much as calling the whole first round.

You can pick a match any time until it **locks**, and you can change your pick until then. A match locks when its first session is scheduled to start. If a match has no start time set, it locks when its result is reported. A later round's matches appear once the round before it is finished, and you pick them then.

**2. Champion pick.** Pick the one player you think will win the tournament. It is worth **16 bonus points**. You can change it until the last Round of 32 match locks, and then it is fixed for the rest of the tournament. If your champion is knocked out, the pick stays on your card, crossed out, and scores nothing.

A perfect card scores 96 points: 80 from matches and 16 from the champion.

## What people can see, and when

The main rule is that **nobody sees anyone else's picks for a match until that match is over.** Championship games are played over several sessions, and we don't want a player checking the site between sessions and seeing that most people picked their opponent.

| | Before the match starts | Between sessions | After the result |
|---|---|---|---|
| Your own pick | Shown, can change | Shown, locked | Shown, marked right or wrong |
| Other people's picks | Hidden | Hidden | Shown as a split, for example "11 to 4" |
| Number of picks | "15 predictions" | "15 predictions" | "15 predictions" |

Champion picks follow the same idea. Only the number of champion picks is shown until the tournament ends. After that, everyone's champion pick is visible.

## Fairness rules

- **Players cannot predict their own matches.** This avoids any question of someone picking against themselves. They can still predict every other match and pick a champion, including themselves.
- **Picks lock before the game starts,** so nobody can pick after watching the opening of a stream.
- **Joining late is fine.** Because each match locks on its own, predictions can open at any point during the Round of 32. Someone who joins late misses the matches that have already started, so they start a little behind, but they can still play.

## The leaderboard

Ranked by total points. Ties are broken by:

1. A correct champion pick.
2. More points from the later rounds (Final, then Semifinals, and so on).

The leaderboard counts only results that are in, so it updates as each match is reported.

## Questions for reviewers

1. Are 1/2/4/8/16 points and a 16-point champion bonus the right balance?
2. Should the champion pick lock at the end of the Round of 32, or earlier?
3. Should the leaderboard show everyone, or only people who made at least a few picks?
4. Later, would people want a play-money side game, for example a pool of points you can bet across the Semifinals and the Final, with payouts shared among the people who backed the winner? This proposal leaves it out to keep the first version simple.

## For becked: how it would be built

This part is technical and can be skipped by everyone else.

- **Storage:** a new `tournament_predictions` table (tournament, match, user, picked slot, timestamps) and one champion pick per user per tournament.
- **Lock time:** the earliest `scheduled_at` among the match's parts, or the match leaving `pending`. Once a lock time has passed, it doesn't move, even if the parts are edited later. Otherwise a participant could reopen picks by rescheduling a part that was already played. In practice that means storing the lock time on the match when the schedule handler writes it, and only letting it move while it is still in the future.
- **Hiding:** the API never returns other people's picks for a pending match, only the count. The split is computed server-side once the match is decided. Admins get no special view.
- **Scoring:** computed from match results when the leaderboard is read. Nothing extra is stored and nothing needs recomputing when an admin edits a result.
- **Proposed PRs, one at a time:**
  1. Table, pick and lock API, and the pick control on the Predictions tab.
  2. Champion pick and the leaderboard.
  3. The reveal: the split and right/wrong marks once a match is decided.
