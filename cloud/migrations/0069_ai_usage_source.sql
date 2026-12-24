-- Where an Explore ask question was asked (issue #520): `site` for POST
-- /v1/query/ask, `discord` for the bot's /per-ankh ask command. Null on the
-- rows of every other feature, as `ip_address` is.
--
-- No limit or budget reads the column: a question counts the same wherever it
-- was asked. Its reader is `./per-ankh admin ask status`.
ALTER TABLE ai_usage ADD COLUMN source TEXT;

-- Every question before this migration was asked on the site.
UPDATE ai_usage SET source = 'site' WHERE feature = 'ask';
