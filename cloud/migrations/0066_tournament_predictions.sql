-- Championship predictions (docs/tournament-predictions-design.md).
--
-- Any signed-in user can pick the winner of each championship match and one
-- champion per tournament. Points are computed from match results when the
-- predictions are read; nothing derived is stored here.
--
-- Each pick records who sat in each seat when it was made (the same
-- user_id + Discord-handle pair as the 0024 match snapshot). A substitute
-- changes the matchup, so a pick whose seats no longer hold those players is
-- void: it scores nothing, and the user can pick the new matchup while the
-- match is still open. Comparing at read time means no slot writer has to
-- touch this table.
--
-- user_id cascades so a nuked user's picks go with them; nuke-user and the
-- seed teardown still delete these rows explicitly (see security.ts and
-- tournament.ts in scripts/admin/commands), because D1's execute path may not
-- apply the cascade.

CREATE TABLE tournament_predictions (
    match_id TEXT NOT NULL REFERENCES tournament_matches(match_id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    tournament_id TEXT NOT NULL REFERENCES tournaments(tournament_id) ON DELETE CASCADE,
    picked_slot_id TEXT NOT NULL REFERENCES tournament_slots(slot_id),
    slot_a_user_id TEXT,
    slot_a_username TEXT,
    slot_b_user_id TEXT,
    slot_b_username TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (match_id, user_id)
);

CREATE INDEX idx_predictions_tournament ON tournament_predictions(tournament_id);
CREATE INDEX idx_predictions_user ON tournament_predictions(user_id);

-- One champion pick per user per tournament. picked_user_id / picked_username
-- are the seat's occupant when the pick was made: a champion who is replaced
-- by a substitute can no longer win, so the pick is void.
CREATE TABLE tournament_champion_predictions (
    tournament_id TEXT NOT NULL REFERENCES tournaments(tournament_id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    picked_slot_id TEXT NOT NULL REFERENCES tournament_slots(slot_id),
    picked_user_id TEXT,
    picked_username TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (tournament_id, user_id)
);

CREATE INDEX idx_champion_predictions_user ON tournament_champion_predictions(user_id);

-- When picks on this match close. Set from the earliest scheduled part by the
-- schedule writer, and allowed to move only while it is still in the future,
-- so rescheduling a part that was already played can't reopen picks. An admin
-- reverting a decided match to pending sets it to the revert time if it was
-- unset, so the match stays closed. A substitution doesn't move it: a match
-- whose first sitting has passed stays closed to the new matchup. A match with
-- no lock time closes when it leaves 'pending'.
ALTER TABLE tournament_matches ADD COLUMN prediction_lock_at TEXT;

-- Backfill: a match already scheduled when this lands would otherwise keep a
-- NULL lock and take picks through its sittings until its schedule is next
-- edited. Same rule as lockAfterScheduleEdit with no current lock: the
-- earliest scheduled part, stored as written. julianday() orders the instants,
-- because the schema accepts any ISO offset and the strings alone don't sort;
-- a value it can't read is skipped rather than sorted first as NULL.
UPDATE tournament_matches
SET prediction_lock_at = (
    SELECT json_extract(p.value, '$.scheduled_at')
    FROM json_each(tournament_matches.parts) AS p
    WHERE julianday(json_extract(p.value, '$.scheduled_at')) IS NOT NULL
    ORDER BY julianday(json_extract(p.value, '$.scheduled_at'))
    LIMIT 1
)
WHERE status = 'pending';
