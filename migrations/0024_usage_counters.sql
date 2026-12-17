/* Self-counted daily usage (sampled API requests and latest D1 size) for the owner's 80% warning. */
CREATE TABLE IF NOT EXISTS usage_counters(day TEXT PRIMARY KEY, requests INTEGER NOT NULL DEFAULT 0, db_bytes INTEGER);
