-- One row per game for the momentum panel's model-written summary (issue
-- #406, cloud/src/momentum-summary/). The row is the claim, the failure
-- record and the text. What an attempt spends is in ai_usage (migration 0062),
-- as feature `momentum_summary`.
--
-- Written only for the games the Overview tab draws a momentum curve for:
-- exactly two human players. A game the summary never applies to has no row.
--
--   status    'pending' while an attempt is running, 'done' once the text is
--             stored, 'failed' after an attempt that stored none. A conditional
--             upsert claims the row before the model call, so two first views
--             at once make one call. A 'pending' row older than the waitUntil
--             limit is an attempt that was cancelled. The first claim after
--             its retry_after takes it over and records 'cancelled' as its
--             reason.
--   attempts  Claims made. The writes that settle an attempt are guarded on
--             it. A claim the AI budgets refuse is given back and not counted.
--   check_failures  Attempts whose reply failed the checks, an unreadable reply
--             included. After two the game is not tried again. A model error,
--             a timeout or a cancelled attempt is not counted. A claim under a
--             different prompt_version or model sets it back to 0 and ignores
--             retry_after, so a new prompt or model tries the game again.
--   retry_after  When the next claim may take the row. A failed check sets it
--             to the time of the failure, so the next view retries. A claim
--             sets it an hour ahead, and a model error or a timeout sets it an
--             hour after the failure, so a failed call, a cancelled one
--             included, waits an hour.
--   last_error  The last failed attempt's reason. Kept once a later attempt
--             succeeds, so `./per-ankh admin momentum-summary failures` still
--             lists the game.
--   headline, points  The text, NULL until status is 'done'. points is JSON:
--             [{ start_turn, end_turn, sentence }], in turn order.
--   parser_version, momentum_version, prompt_version, model  What the last
--             attempt ran against. Nothing regenerates a stored summary; these
--             are what a later regeneration command would select on.
--
-- ON DELETE CASCADE removes the text with the game. It also fires on the games
-- row's INSERT OR REPLACE when a save is re-imported, so handleGameUpload
-- captures the row and restores it in the same batch: a reparse does not
-- replace a stored summary. Not pruned, and it holds no IP address or user id.
CREATE TABLE momentum_summaries (
    game_id TEXT PRIMARY KEY REFERENCES games(game_id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('pending', 'done', 'failed')),
    attempts INTEGER NOT NULL,
    check_failures INTEGER NOT NULL,
    retry_after TEXT NOT NULL,
    last_error TEXT,
    headline TEXT,
    points TEXT,
    parser_version TEXT NOT NULL,
    momentum_version INTEGER NOT NULL,
    prompt_version INTEGER NOT NULL,
    model TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_momentum_summaries_updated_at ON momentum_summaries(updated_at);
