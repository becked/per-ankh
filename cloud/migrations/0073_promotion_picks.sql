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
-- saves that was 149 of 3,802 counted units, about 4%. Units that died are not
-- in the save and are not counted.
--
-- The first promotion is the one whose odds are known. Every new unit of a type
-- is dealt four promotions from the same list, and the later hands depend on
-- what the unit already has.
--
-- The rows are counted from the blob's `units` and `unit_promotions` at upload
-- and at reindex. `unit_type` is the type at the end of the game, so an Archer
-- upgraded to a Longbowman counts as a Longbowman. Rows for every seat, AI
-- included, like tech_draws. There is no index on `promotion`, because the
-- stats read whole games.
CREATE TABLE promotion_picks (
    game_id TEXT NOT NULL REFERENCES games(game_id) ON DELETE CASCADE,
    player_index INTEGER NOT NULL,
    unit_type TEXT NOT NULL,    -- UNIT_*
    promotion TEXT NOT NULL,    -- PROMOTION_*
    units INTEGER NOT NULL,     -- the seat's units of this type that took it first
    PRIMARY KEY (game_id, player_index, unit_type, promotion)
);
