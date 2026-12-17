/* Per-device push preference: 'all' messages or only 'decisions' (owner decision requests). */
ALTER TABLE push_subscriptions ADD COLUMN push_mode TEXT NOT NULL DEFAULT 'all';
