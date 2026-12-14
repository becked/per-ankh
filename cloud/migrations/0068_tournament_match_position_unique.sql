-- One match per position in a round.
--
-- A championship match is now created as soon as both matches that feed it
-- are decided, one match at a time (issue #488), rather than with its whole
-- round in one batch. Two reports that decide both feeders at the same moment
-- both see the pair as ready and both insert next-round match k. The round's
-- own UNIQUE(tournament_id, phase, division, round_number) cannot stop that:
-- it guards the round row, and a championship round's division is NULL, which
-- SQLite treats as distinct from every other NULL. This index is what makes
-- the second insert a no-op (the insert uses ON CONFLICT DO NOTHING).
--
-- Every path that creates a match sets match_index: round generation numbers
-- a round 1..N, and a late pairing takes the round's MAX + 1. Production held
-- 144 matches when counted for issue #488 (2026-12-14), none with a NULL
-- match_index and no duplicate (round_id, match_index) pair, so the index
-- builds without a cleanup.
CREATE UNIQUE INDEX idx_matches_round_position
    ON tournament_matches(round_id, match_index);
