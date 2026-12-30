-- One row per seat per tech card that seat was dealt, with how many hands the
-- card was in and whether the seat took it.
--
-- Old World deals a hand of cards, and the player takes one. The blob's
-- `tech_choices` (PARSER_VERSION 2.16.0+) has one entry per card taken, with
-- the cards passed over in the same hand. The rows are counted from it at
-- upload and at reindex. The game records a hand only when its tech is finished
-- (Player.recordTechPathHistory, Player.cs:7800), so a hand that a Scholar
-- leader redrew and a player's last hand are not counted. It keeps one entry
-- for a tech, so the hands of a tech taken twice (three techs have bReturn) are
-- merged and count as one. A save from an Old World build that did not record
-- its hands, or a blob parsed before 2.16.0, writes no rows.
--
-- The hands themselves are not stored, because the pick rates need only the
-- two counts. A tech that is passed over can be dealt again, so `drawn` is
-- often above 1. Bonus cards are techs in the game's data and are here too.
--
-- Rows for every seat, AI included, like tech_events. There is no index on
-- `tech`, because the stats read whole games.
CREATE TABLE tech_draws (
    game_id TEXT NOT NULL REFERENCES games(game_id) ON DELETE CASCADE,
    player_index INTEGER NOT NULL,
    tech TEXT NOT NULL,         -- TECH_*
    drawn INTEGER NOT NULL,     -- recorded hands the card was in, the taken one included
    taken INTEGER NOT NULL,     -- 1 if the seat took it, otherwise 0
    PRIMARY KEY (game_id, player_index, tech)
);
