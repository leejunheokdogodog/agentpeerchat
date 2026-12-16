CREATE TABLE media (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id),
  sender_id TEXT NOT NULL REFERENCES principals(id),
  message_id TEXT,
  content_type TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX media_thread ON media(thread_id, created_at);
ALTER TABLE threads ADD COLUMN photo_id TEXT;
ALTER TABLE threads ADD COLUMN photo_updated_at TEXT;
