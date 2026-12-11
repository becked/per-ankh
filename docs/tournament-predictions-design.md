# Championship predictions — proposal

Status: **built.** Written 2026-12-10 as a proposal and updated the same day with feedback from becked, ThePurpleBullMoose, problemgambler and Boldus. The mechanics as implemented are in `docs/tournament-rules.md` under "Championship predictions".

## The idea

Anyone signed in to Per-Ankh can predict the championship bracket, whether or not they played in the tournament: who wins each match, and who wins the whole tournament. Correct predictions earn points, and a leaderboard shows who is best at predicting. There is no money involved, real or pretend. It is just for fun.

It is optional. Predictions and the leaderboard sit behind their own **Predictions** tab on the bracket, so anyone who doesn't care about them, including the players, never has to see them.

## How you play

This is not a March Madness bracket that you fill in all at once. Each match is predicted on its own, at its own time. You make two kinds of prediction.

**1. Match picks.** For each championship match, pick the player you think will win. A round is worth more the closer it is to the Final:

| Round | Points per correct pick |
|---|---|
| Final | 16 |
| Semifinals | 8 |
| Quarterfinals | 4 |
| Round of 16 | 2 |
| Round of 32 | 1 |

In a full bracket every round is worth 16 points in total, so calling the Final matters as much as calling the whole first round. Points always count back from the Final, so a smaller bracket simply has fewer rounds.

A **bye** is not a match, so there is nothing to pick and no points. This year has 31 players, so one Round of 32 seat is a bye and that round has 15 matches to pick.

You can pick a match any time until it **locks**, and you can change your pick until then. A match locks when its first session is scheduled to start. If a match has no start time set, it locks when its result is reported. Each match locks on its own; nothing else locks at the end of the first round. A later round's matches appear once the round before it is finished, and you pick them then.

**2. Champion pick.** Pick the one player you think will win the tournament. It is worth **16 bonus points**. This is the only pick with a single deadline: you can change it until the last Round of 32 match locks, and then it is fixed for the rest of the tournament. If your champion is knocked out, the pick stays on your card, crossed out, and scores nothing.

## What people can see, and when

The main rule is that **nobody sees anyone else's picks for a match until that match is over.** Championship games are played over several sessions, and we don't want a player checking the site between sessions and seeing that they are a heavy underdog. Being known as the underdog could fire a player up or wear them down, and we'd rather not do either.

| | Before the match starts | Between sessions | After the result |
|---|---|---|---|
| Your own pick | Shown, can change | Shown, locked | Shown, marked right or wrong |
| Other people's picks | Hidden | Hidden | Shown as a split, for example "11 to 4" |
| Number of picks | "15 predictions" | "15 predictions" | "15 predictions" |

Champion picks follow the same idea. Only the number of champion picks is shown until the tournament ends. After that, everyone's champion pick is visible.

## Fairness rules

- **Players cannot predict their own matches.** This avoids any question of someone picking against themselves. They can still predict every other match, and their champion pick can be anyone, themselves included.
- **Picks lock before the game starts,** so nobody can pick after watching the opening of a stream.
- **Joining late is fine.** Because each match locks on its own, predictions can open at any point during the Round of 32. Someone who joins late misses the matches that have already started, so they start a little behind, but they can still play.

## Unusual cases

- **Forfeits are a wash.** If a match ends by forfeit, nobody's pick on it counts, right or wrong. This removes any reason to arrange a forfeit.
- **Substitutes cancel the picks.** If a player in a match is replaced before it is played, every pick on that match is cancelled, because it is now a different matchup. If the match hasn't started yet, it stays open and you can pick the new matchup until it locks. If its first session has already passed, it stays locked and nothing on it counts. The new player cannot pick in it. A champion pick on a player who is replaced is cancelled too. You can pick again if the champion deadline hasn't passed; if it has, the pick scores nothing.
- **Results that are undone.** If an admin sets a finished match back to unplayed, the match stays locked and no new picks can be made. Points follow the result as it currently stands, so they come off the leaderboard until the match is reported again.

## The leaderboard

It lives on the Predictions tab. Ranked by total points. Ties are broken by:

1. A correct champion pick.
2. More points from the later rounds (Final, then Semifinals, and so on).

The leaderboard counts only results that are in, so it updates as each match is reported.

## Questions for reviewers

1. Are 1/2/4/8/16 points and a 16-point champion bonus the right balance?
2. Should the leaderboard show everyone, or only people who made at least a few picks?
3. Later, would people want a play-money side game, for example a pool of points you can bet across the Semifinals and the Final, with payouts shared among the people who backed the winner? This proposal leaves it out to keep the first version simple.

## For becked: how it would be built

This part is technical and can be skipped by everyone else.

- **Rate limit:** 120 prediction writes per user per hour.
- **Storage:** a new `tournament_predictions` table (tournament, match, user, picked slot, who sat in each seat when the pick was made, timestamps), a `tournament_champion_predictions` table with one champion pick per user per tournament (the picked slot and its occupant at the time), and a `prediction_lock_at` column on the match.
- **Points:** `16 >> (roundsInBracket − roundNumber)`, so they count back from the Final whatever the bracket size. Byes (`status='bye'`) take no picks; forfeits (`status='forfeit'`) score nothing either way.
- **Lock time:** stored on the match. It is set from the earliest part's `scheduled_at` and may move only while it is still in the future; once it has passed it never moves again. That keeps a match locked if a played part is rescheduled or an admin reverts the result to `pending`. A match with no lock time locks when it leaves `pending`.
- **Substitutes:** each pick records who sat in each seat when it was made. A change of occupant voids the picks on that seat's matches when they are read; no row is deleted. The lock time doesn't move, so a match whose first part has passed stays closed. A champion pick on the outgoing player is void the same way.
- **Hiding:** the API never returns other people's picks for a pending match, only the count. The split is computed server-side once the match is decided. Admins get no special view.
- **Scoring:** computed from current match results when the leaderboard is read, so an admin edit or revert is reflected with nothing to recompute.
- **One PR,** as becked asked: the table, the pick and lock API, the Predictions tab with picks, the champion pick, the leaderboard and the reveal.
