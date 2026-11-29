-- Who moves when: the game's turn style and simultaneous opening, and each
-- seat's place in the turn order (issue #390).
--
-- All four are derived at upload and reindex (cloud/src/derive-turn-order.ts,
-- which cites the game rules), so the stats bundle and Explore read a column
-- rather than recomputing the order per request.
--
-- games.turn_style is the setup bag's `@TurnStyle`, verbatim.
-- games.simultaneous_turns is `@SimultaneousTurns`, the length of the
-- simultaneous opening; the parser writes it only when above zero, so a bag
-- without it stores 0. Both are NULL for a blob below PARSER_VERSION 2.28.0,
-- which has no bag: unknown, not zero.
--
-- player_summaries.turn_position is the seat's 1-based place in the turn-1
-- order and turn_position_count is how many places its game has: its seats,
-- or its teams in a team game that moves team by team. Both are NULL under
-- TURNSTYLE_SIMULTANEOUS, for a game with more than two seats and no team
-- data (a blob below 2.31.0), and for a team game with no recorded style.
--
-- Counted over the 116 saves in test-data/saves/: every one carries a setup
-- bag; 80 are TURNSTYLE_STRICT, 33 TURNSTYLE_TIGHT, 2 TURNSTYLE_SIMULTANEOUS
-- and 1 TURNSTYLE_TEAMS; 16 carry a SimultaneousTurns (5, 10, 15 or 20). Of
-- the 339 seats, 4 get no position, the human seats of the two simultaneous
-- duels. No save is a team game.
--
-- Existing rows arrive by `./per-ankh admin reindex-all`, which rebuilds both
-- tables' columns from the stored blob (handleAdminReindex). What a blob does
-- not carry, a reindex cannot fill: below 2.28.0 there is no style, and below
-- 2.31.0 a game with more than two seats has no team data. Those need the
-- reparse sweep.
--
-- No index: the readers group and filter over a corpus already narrowed by
-- game_id.
ALTER TABLE games ADD COLUMN turn_style TEXT;
ALTER TABLE games ADD COLUMN simultaneous_turns INTEGER;
ALTER TABLE player_summaries ADD COLUMN turn_position INTEGER;
ALTER TABLE player_summaries ADD COLUMN turn_position_count INTEGER;
