-- User guides become articles (issue #522): the tables, the `guide_id` column,
-- the indexes, and the values that name the feature in `ai_usage` and `events`.
-- 0059 documents the tables' design, under their old names.
--
-- RENAME TABLE and RENAME COLUMN carry the foreign keys and the indexes'
-- definitions with them, so no table is rebuilt. An index keeps its old name,
-- and SQLite cannot rename one, so each is dropped and created again.
--
-- `r2_key` values and the image addresses inside stored documents are not
-- rewritten, and new images go under `articles/` (ARTICLE_IMAGE_KEY_ROOT,
-- src/lib/articles/public-urls.ts). Production held no guide images on
-- 2026-12-24. An image stored under `guides/` before this runs would need its
-- object copied and its article's documents rewritten.

ALTER TABLE guides RENAME TO articles;
ALTER TABLE guide_images RENAME TO article_images;
ALTER TABLE guide_reports RENAME TO article_reports;
ALTER TABLE guide_publishes RENAME TO article_publishes;

ALTER TABLE articles RENAME COLUMN guide_id TO article_id;
ALTER TABLE article_images RENAME COLUMN guide_id TO article_id;
ALTER TABLE article_reports RENAME COLUMN guide_id TO article_id;
ALTER TABLE article_publishes RENAME COLUMN guide_id TO article_id;

DROP INDEX idx_guides_user;
DROP INDEX idx_guides_published;
DROP INDEX idx_guides_featured;
DROP INDEX idx_guide_images_guide;
DROP INDEX idx_guide_reports_open;
DROP INDEX idx_guide_publishes_user;
DROP INDEX idx_guide_publishes_created;

CREATE INDEX idx_articles_user ON articles(user_id, created_at);
CREATE INDEX idx_articles_published
    ON articles(published_at) WHERE published_doc IS NOT NULL AND taken_down_at IS NULL;
CREATE INDEX idx_articles_featured
    ON articles(featured_at) WHERE featured_at IS NOT NULL;
CREATE INDEX idx_article_images_article ON article_images(article_id);
CREATE INDEX idx_article_reports_open
    ON article_reports(created_at) WHERE resolved_at IS NULL;
CREATE INDEX idx_article_publishes_user ON article_publishes(user_id, created_at);
CREATE INDEX idx_article_publishes_created ON article_publishes(created_at);

-- The classifiers' daily ceiling and the month's cost read rows by feature, so
-- rows left under the old names would drop out of the one and be priced as an
-- unknown feature in the other.
UPDATE ai_usage SET feature = 'article_image' WHERE feature = 'guide_image';
UPDATE ai_usage SET feature = 'article_text' WHERE feature = 'guide_text';

-- The hourly limits count some of these types, and the moderation history is
-- kept forever, so both stay under one name. The metadata names the row by the
-- column's name.
UPDATE events
SET event_type = 'article_' || substr(event_type, length('guide_') + 1),
    metadata = CASE
        WHEN json_extract(metadata, '$.guide_id') IS NULL THEN metadata
        ELSE json_remove(
            json_set(metadata, '$.article_id', json_extract(metadata, '$.guide_id')),
            '$.guide_id'
        )
    END
WHERE event_type IN (
    'guide_image_upload_attempt',
    'guide_export',
    'guide_publish',
    'guide_delete',
    'guide_report',
    'guide_moderate'
);
