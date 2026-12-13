-- One row per seat per mercenary event that seat was offered, and whether it
-- took the unit.
--
-- A mercenary event is an event story with an option that grants the chooser
-- units through a bonus flagged `bMercenaryUnit` (scripts/bake-mercenary-
-- events.ts lists them). Hiring a tribe's unit on the map is a different
-- mechanic and is not here. The rows are projected at upload and at reindex
-- from the blob's `mercenary_events` (PARSER_VERSION 2.35.0+). A blob parsed
-- earlier has no such field and indexes no rows, so a stored game gets its
-- rows from a reparse rather than a reindex.
--
-- The save records an event's last firing turn and the set of options the
-- seat chose, with no turn and no count on the choice
-- (src/lib/parser/derive/mercenary-events.ts). So a seat has one row per
-- event, except where it chose more than one of an event's accept options:
-- two of the 160 (seat, event) pairs across test-data/saves/ did, and each
-- gets one row per option. `slot` numbers a seat's rows of one event from 0,
-- in the event's option order, which is what keeps those rows apart in the
-- primary key. A seat that took the same accept option more than once still
-- has one row, with the units of one take.
--
-- Over test-data/saves/: 162 rows over 102 seats in 68 of the 100 saves, 130
-- taken and 32 not, with 133 units in the taken rows.
--
-- Rows for every seat, AI included, like player_units_produced. Shape
-- precedent: player_units_produced (migration 0057), and the secondary index
-- is on the event for the same reason that table's is on unit_type: it is the
-- column a question narrows by.
CREATE TABLE mercenary_events (
    game_id TEXT NOT NULL REFERENCES games(game_id) ON DELETE CASCADE,
    player_index INTEGER NOT NULL,
    event TEXT NOT NULL,
    slot INTEGER NOT NULL,      -- ordinal of the row within (player, event), from 0
    turn INTEGER NOT NULL,
    taken INTEGER NOT NULL,     -- 0 or 1
    unit_type TEXT,             -- UNIT_*, null for a class grant or an unresolved offer
    unit_class TEXT,            -- BONUSUNITCLASS_*, null otherwise
    units INTEGER NOT NULL,     -- units one take granted; 0 when not taken
    PRIMARY KEY (game_id, player_index, event, slot)
);

CREATE INDEX idx_mercenary_events_event ON mercenary_events(event);
