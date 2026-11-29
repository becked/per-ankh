-- User guides (issue #401): formatted text with inline screenshots, written by
-- any signed-in user and published publicly after an automatic text gate.

-- ============================================================
-- GUIDES
-- One row per guide. Two document slots, each a Tiptap JSON document validated
-- by cloud/src/schemas/guide.ts:
--
--   working_*    the author's copy. Autosave writes it. Never classified.
--   published_*  what readers see. Publishing copies the working copy here
--                after the text gate passes, so a refused publish of changes
--                leaves the last published version live.
--
-- working_rev is the autosave guard: a save names the revision it was made
-- from, and a save from a stale tab is refused rather than overwriting newer
-- text. Publish names it too, so what is published is the text the author was
-- looking at. published_rev is the working revision the published copy was
-- taken from, so working_rev > published_rev means unpublished changes.
--
-- slug is the public URL. NULL until the first publish, set then, and never
-- changed after, so a title edit does not break a link. UNIQUE, and SQLite
-- allows any number of NULLs under a UNIQUE column, so drafts need no slug.
--
-- taken_down_at / taken_down_by close the row. A takedown deletes the guide's
-- images and purges them, and the guide is not returned to its author as a
-- draft: no reader returns a taken-down row, the author's own list included.
-- The row stays so the decision and the slug stay recorded.
--
-- featured_at / featured_by are the home panel's curation, the
-- game_screenshots shape.
-- ============================================================
CREATE TABLE guides (
    guide_id TEXT PRIMARY KEY,                            -- nanoid(21)
    user_id TEXT NOT NULL REFERENCES users(user_id),
    slug TEXT UNIQUE,

    working_title TEXT NOT NULL,
    working_doc TEXT NOT NULL,
    working_rev INTEGER NOT NULL DEFAULT 0,
    working_updated_at TEXT NOT NULL DEFAULT (datetime('now')),

    published_title TEXT,
    published_doc TEXT,
    published_rev INTEGER,
    first_published_at TEXT,
    published_at TEXT,                                    -- the latest publish

    featured_at TEXT,
    featured_by TEXT REFERENCES users(user_id),
    taken_down_at TEXT,
    taken_down_by TEXT REFERENCES users(user_id),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- The author's list, and the unpublished-drafts cap's COUNT(*).
CREATE INDEX idx_guides_user ON guides(user_id, created_at);
-- The home panel's newest-published leg.
CREATE INDEX idx_guides_published
    ON guides(published_at) WHERE published_doc IS NOT NULL AND taken_down_at IS NULL;
-- The home panel's featured leg. Partial, because the starred rows are a
-- handful of the table.
CREATE INDEX idx_guides_featured
    ON guides(featured_at) WHERE featured_at IS NOT NULL;

-- ============================================================
-- GUIDE_IMAGES
-- One row per stored image. The bytes are a WebP in SCREENSHOT_BUCKET at
-- guides/{guide_id}/{image_id}.webp, made and screened the way a game
-- screenshot is (cloud/src/screenshots/clef.ts, unchanged bands). An image in
-- the classifier's review band is refused rather than queued: guide text has no
-- admin review step, so neither do its images.
--
-- A document's image `src` must name a row here belonging to the same guide.
-- An image no working or published document references is deleted by the
-- nightly sweep (cloud/src/guides/sweep.ts), once it is a day old.
--
-- `user_id` is the uploader, who is always the guide's author.
-- ============================================================
CREATE TABLE guide_images (
    image_id TEXT PRIMARY KEY,                            -- nanoid(21)
    guide_id TEXT NOT NULL REFERENCES guides(guide_id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(user_id),
    r2_key TEXT NOT NULL,
    width INTEGER NOT NULL,                               -- of the stored variant
    height INTEGER NOT NULL,
    size_bytes INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- The per-guide cap's COUNT(*), and the src check on save.
CREATE INDEX idx_guide_images_guide ON guide_images(guide_id);

-- ============================================================
-- GUIDE_REPORTS
-- A viewer reports a published guide, an admin resolves it. The
-- screenshot_reports shape (0050), and for its reasons: the queue needs state,
-- and one open report per reporter per guide.
-- ============================================================
CREATE TABLE guide_reports (
    guide_id TEXT NOT NULL REFERENCES guides(guide_id) ON DELETE CASCADE,
    reporter_user_id TEXT NOT NULL REFERENCES users(user_id),
    reason TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    resolved_at TEXT,
    resolved_by TEXT REFERENCES users(user_id),
    PRIMARY KEY (guide_id, reporter_user_id)
);

CREATE INDEX idx_guide_reports_open
    ON guide_reports(created_at) WHERE resolved_at IS NULL;

-- ============================================================
-- GUIDE_PUBLISHES
-- One row per publish attempt that reaches the text gate. The publish caps
-- read it: new guides per day and per 30 days, publishes of changes per day,
-- and attempts per hour, which is what bounds classifier spend on refused
-- publishes.
--
-- Its own table rather than `events` rows, the query_asks shape (0058): the
-- 30-day window outlives the events rate-limit bucket, and the counts filter on
-- two flags `events` would hold only as JSON. No foreign key to guides, so an
-- author who deletes a guide does not get its publishes back. Pruned nightly
-- (GUIDE_PUBLISHES_RETENTION, cloud/src/retention.ts).
-- ============================================================
CREATE TABLE guide_publishes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guide_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    first INTEGER NOT NULL,                               -- 1 for a guide's first publish
    published INTEGER NOT NULL DEFAULT 0,                 -- 1 once the gate passed and the copy landed
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_guide_publishes_user ON guide_publishes(user_id, created_at);
CREATE INDEX idx_guide_publishes_created ON guide_publishes(created_at);

-- ============================================================
-- USERS.TERMS_ACCEPTED_AT
-- One rules text now covers screenshots and guides, so the column loses its
-- screenshot prefix. It holds when the account last accepted the rules; an
-- acceptance older than TERMS_EFFECTIVE_AT (src/lib/terms/effective.ts) must be
-- given again before the next upload or publish.
-- ============================================================
ALTER TABLE users RENAME COLUMN screenshot_terms_accepted_at TO terms_accepted_at;
