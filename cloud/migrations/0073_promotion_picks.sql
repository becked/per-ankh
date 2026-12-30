-- How many of each seat's units of each type have each promotion.
--
-- The rows are counted from the blob's `units` and `unit_promotions` at upload
-- and at reindex. The save lists only the promotions of the units on the map when
-- it was written, so units that died are not counted. `unit_type` is the type at
-- the end of the game, so an Archer upgraded to a Longbowman counts as a
-- Longbowman.
--
-- Some promotions need an earlier one first, such as Combat II, which needs
-- Combat I. A unit counts only for the last one it took in such a series, because
-- otherwise a unit with Combat III would count three times and Combat I would
-- look more popular than it is. A unit with promotions from several series
-- counts once for each.
--
-- A random promotion, which the Holy War law gives new units, is counted too,
-- because the save does not say which promotions the player chose. The effects a
-- city gives its units for free are not promotions in the save and are not
-- counted. For example, units from Assyrian cities start with the effect of
-- Focus I and can't pick it, so Focus I is counted less often than units have it.
--
-- Rows for every seat, AI included, like tech_draws. There is no index on
-- `promotion`, because the stats read whole games.
CREATE TABLE promotion_picks (
    game_id TEXT NOT NULL REFERENCES games(game_id) ON DELETE CASCADE,
    player_index INTEGER NOT NULL,
    unit_type TEXT NOT NULL,    -- UNIT_*
    promotion TEXT NOT NULL,    -- PROMOTION_*
    units INTEGER NOT NULL,     -- the seat's units of this type that have it
    PRIMARY KEY (game_id, player_index, unit_type, promotion)
);
