-- The Discord bot's tournament posts (issue #548).
--
-- One row per tournament the bot posts for. A tournament with no row gets no
-- posts. Set by the operator with `./per-ankh admin tournament discord-set`;
-- no API writes the ids.
CREATE TABLE tournament_discord_config (
    tournament_id TEXT PRIMARY KEY REFERENCES tournaments(tournament_id) ON DELETE CASCADE,
    -- Upcoming matches go to the tournament channel, for viewers.
    tournament_channel_id TEXT NOT NULL,
    stream_role_id TEXT NOT NULL,
    -- Calls for casters go to the casters channel.
    casters_channel_id TEXT NOT NULL,
    casters_role_id TEXT NOT NULL,
    -- The UTC date (YYYY-MM-DD) of the last daily run. The daily job claims
    -- the date before it posts, so a cron that runs twice posts once.
    last_daily_on TEXT
);

-- What the bot has announced: one row per sitting, audience and time. The time
-- is part of the key, so a sitting that moves is announced again.
--
-- scheduled_at is the instant as toISOString() writes it, not the string in
-- the `parts` blob, which can carry any ISO offset.
CREATE TABLE tournament_match_announcements (
    match_id TEXT NOT NULL REFERENCES tournament_matches(match_id) ON DELETE CASCADE,
    -- Unique only within a match (migration 0029).
    part_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('casters', 'viewers')),
    scheduled_at TEXT NOT NULL,
    announced_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (match_id, part_id, kind, scheduled_at)
);
