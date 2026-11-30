-- `query_asks` becomes `ai_usage`: one row per unit of Workers AI work, for
-- every feature that calls a model (issue #413, cloud/src/ai-usage.ts). The
-- month's AI budget sums this one table, so a model call that writes no row
-- here is spend the budget never sees.
--
-- `feature` says which call wrote the row, and so which model's prices its
-- tokens are charged at (FEATURE_PRICES in ai-usage.ts):
--
--   ask           an Explore ask question (POST /v1/query/ask). One row per
--                 question, summed over its calls, so a retry is not a second
--                 question. Every ask limit still counts these rows.
--   screenshot    one Clef call on a game screenshot upload.
--   guide_image   one Clef call on a guide image upload.
--   guide_text    one Clef call on a guide publish.
--
-- A rebuild rather than RENAME plus ADD COLUMN: a NOT NULL column can only be
-- added with a default, and a default feature would price a writer that left
-- the column out as an ask.
--
-- The classifier rows carry no IP address. No reader counts them per IP, and
-- the table keeps only what a reader needs.
--
-- Pruned nightly (AI_USAGE_RETENTION, cloud/src/retention.ts).
CREATE TABLE ai_usage (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    feature TEXT NOT NULL,
    user_id TEXT NOT NULL,
    ip_address TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    -- As the model's replies report them. input_tokens includes
    -- cached_input_tokens. Written at worst case before the first call and
    -- replaced with the reported counts after the last, so work in flight, or
    -- a call that threw, counts at worst case.
    input_tokens INTEGER NOT NULL,
    cached_input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL
);

INSERT INTO ai_usage
    (id, feature, user_id, ip_address, created_at,
     input_tokens, cached_input_tokens, output_tokens)
SELECT id, 'ask', user_id, ip_address, created_at,
       input_tokens, cached_input_tokens, output_tokens
FROM query_asks;

DROP TABLE query_asks;

CREATE INDEX idx_ai_usage_created_at ON ai_usage(created_at);
CREATE INDEX idx_ai_usage_user_created ON ai_usage(user_id, created_at);
CREATE INDEX idx_ai_usage_ip_created ON ai_usage(ip_address, created_at);
