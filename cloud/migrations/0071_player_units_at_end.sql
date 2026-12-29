-- One row per seat per unit type, and how many of that type the seat owned
-- when the save was written (issue #574).
--
-- Counted from the blob's `units`, which has one entry per unit on the map.
-- player_units_produced (migration 0057) cannot answer the same question: it
-- counts units that later died, and leaves out units a city never trained.
-- Over the 114 saves in test-data/saves/, 797 of the 3,433 (seat, unit type)
-- pairs here have no row there.
--
-- A unit with no owning player, such as a tribe's, has no row: 2,407 of the
-- 17,538 units in those saves.
--
-- A seat has no row for a type it owned none of, so an average over rows would
-- leave those seats out. 34 of the 335 seats in those saves own no units at
-- all.
--
-- Every parser version writes `units`, so existing games get their rows from
-- the admin reindex (handleAdminReindex, cloud/src/games.ts) with no reparse.
--
-- Shape precedent: player_units_produced, and the secondary index is on
-- unit_type for the reason given there.
CREATE TABLE player_units_at_end (
    game_id TEXT NOT NULL REFERENCES games(game_id) ON DELETE CASCADE,
    player_index INTEGER NOT NULL,
    unit_type TEXT NOT NULL,
    count INTEGER NOT NULL,
    PRIMARY KEY (game_id, player_index, unit_type)
);

CREATE INDEX idx_player_units_at_end_unit ON player_units_at_end(unit_type);
