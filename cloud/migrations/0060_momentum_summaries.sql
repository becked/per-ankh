-- One row per game for the momentum panel's model-written summary (issue
-- #406, cloud/src/momentum-summary/). The row is the claim, the failure
-- record, the spend ledger and the text.
--
-- Written only for the games the Overview tab draws a momentum curve for:
-- exactly two human players. A game the summary never applies to has no row.
--
--   status    'pending' while an attempt is running, 'done' once the text is
--             stored, 'failed' after an attempt that stored none. A conditional
--             upsert claims the row before the model call, so two first views
--             at once make one call. A 'pending' row older than the waitUntil
--             limit is an attempt that was cancelled, and the next claim takes
--             it over and records 'cancelled' as its reason.
--   attempts  Claims made. After two failed attempts the game is not tried
--             again.
--   last_error  The last failed attempt's reason. Kept once a later attempt
--             succeeds, so `./per-ankh admin momentum-summary failures` still
--             lists the game.
--   headline, points  The text, NULL until status is 'done'. points is JSON:
--             [{ start_turn, end_turn, sentence }], in turn order.
--   parser_version, momentum_version, prompt_version, model  What the last
--             attempt ran against. Nothing regenerates a stored summary; these
--             are what a later regeneration command would select on.
--
-- Token counts are summed over the row's attempts. An attempt adds its worst
-- case when it claims the row and replaces that with the reported counts when
-- it settles, as query_asks does (migration 0058), so an attempt in flight, or
-- one that was cancelled, counts at worst case. input_tokens includes
-- cached_input_tokens. The monthly budget sums the token columns over rows
-- updated in the UTC calendar month.
--
-- ON DELETE CASCADE removes the text with the game. It also fires on the games
-- row's INSERT OR REPLACE when a save is re-imported, so handleGameUpload
-- captures the row and restores it in the same batch: a reparse does not
-- replace a stored summary. Not pruned, and it holds no IP address or user id.
CREATE TABLE momentum_summaries (
    game_id TEXT PRIMARY KEY REFERENCES games(game_id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('pending', 'done', 'failed')),
    attempts INTEGER NOT NULL,
    last_error TEXT,
    headline TEXT,
    points TEXT,
    parser_version TEXT NOT NULL,
    momentum_version INTEGER NOT NULL,
    prompt_version INTEGER NOT NULL,
    model TEXT NOT NULL,
    input_tokens INTEGER NOT NULL,
    cached_input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_momentum_summaries_updated_at ON momentum_summaries(updated_at);
