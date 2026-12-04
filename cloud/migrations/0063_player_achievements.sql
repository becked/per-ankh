-- One row per seat per achievement that seat earned in the game.
--
-- The profile's Achievements tab lists what a user earned across their
-- uploads. That is a question over many games, and the blob that answers it
-- for one game lives in R2, so the rows are projected here at upload and at
-- reindex, from the blob's `player_achievements` (PARSER_VERSION 2.32.0+). A
-- blob parsed earlier has no such field and indexes no rows, so a stored game
-- gets its rows from a reparse rather than a reindex.
--
-- `turn` is the turn of the log line that recorded the achievement's delivery,
-- and NULL for an id the save still held queued, which records no turn
-- (src/lib/parser/derive/player-achievements.ts). Over test-data/saves/: 1,020
-- rows across 122 seats in 88 of the 114 saves, 295 with a turn and 725
-- without.
--
-- Rows for every seat that has any, like player_units_produced: the reader
-- picks the uploader's seat through player_summaries.is_uploader, which is the
-- join every per-user read already takes.
--
-- Shape precedent: player_units_produced (migration 0057). No secondary
-- index: the one reader reaches rows by (game_id, player_index), which the
-- primary key's leading columns serve.
CREATE TABLE player_achievements (
    game_id TEXT NOT NULL REFERENCES games(game_id) ON DELETE CASCADE,
    player_index INTEGER NOT NULL,
    achievement TEXT NOT NULL,
    turn INTEGER,
    PRIMARY KEY (game_id, player_index, achievement)
);
