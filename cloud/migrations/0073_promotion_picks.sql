-- For each seat and unit type, how many of the seat's units took each promotion
-- as their first one.
--
-- The save lists the promotions of the units on the map when it was written,
-- without the order they were taken in. So a unit is counted only when it has
-- gained a level and has exactly one promotion. Each level lets the player pick
-- one promotion (Unit.promote, Unit.cs:14351). While a player has the Holy War
-- law, their cities also give each new unit a random promotion
-- (City.getNumRandomPromotions, City.cs:8929), which comes without a level. Such
-- a unit is still counted if it has since gained a level and the player has not
-- used it, because the blob does not say which levels were used. In 653 local
-- saves that was 125 of the 3,110 units counted for human players, about 4%.
-- Units that died are not in the save and are not counted.
--
-- The first promotion is the one whose odds are known. New units of a type are
-- dealt four promotions from the same list, unless they have been given the
-- effect of one of those promotions for free. A unit can't pick a promotion
-- whose effect it already has, and it can be dealt another in its place
-- (Unit.isPromotionValid, Unit.cs:14245). A city can give such effects to the
-- units it trains (City.createBuildUnit, City.cs:8876). Assyrian cities give
-- every unit Focus I, and cities of a Champions family give Steadfast. Events
-- can give them too. Units with such an effect are not counted, even if
-- they got it after their first pick, because the save does not say when they
-- got it. In the same saves they were 692 of the 3,802 units that met the other
-- conditions, about 18%.
--
-- The rows are counted from the blob's `units`, `unit_promotions` and
-- `unit_effects` at upload and at reindex. A blob from before parser 2.25.0 has
-- no `unit_effects` and writes no rows until the game is reparsed. `unit_type`
-- is the type at the end of the game, so an Archer upgraded to a Longbowman
-- counts as a Longbowman. Rows for every seat, AI included, like tech_draws.
-- There is no index on `promotion`, because the stats read whole games.
CREATE TABLE promotion_picks (
    game_id TEXT NOT NULL REFERENCES games(game_id) ON DELETE CASCADE,
    player_index INTEGER NOT NULL,
    unit_type TEXT NOT NULL,    -- UNIT_*
    promotion TEXT NOT NULL,    -- PROMOTION_*
    units INTEGER NOT NULL,     -- the seat's units of this type that took it first
    PRIMARY KEY (game_id, player_index, unit_type, promotion)
);
