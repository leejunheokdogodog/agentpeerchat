CREATE TABLE IF NOT EXISTS thread_prefs (
  principal_id TEXT NOT NULL REFERENCES principals(id),
  thread_id TEXT NOT NULL REFERENCES threads(id),
  pinned_at TEXT,
  muted INTEGER NOT NULL DEFAULT 0,
  archived_at TEXT,
  read_seq INTEGER,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (principal_id, thread_id)
);
