CREATE TABLE IF NOT EXISTS ios_muted_threads (
 principal_id TEXT NOT NULL REFERENCES principals(id) ON DELETE CASCADE,
 thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
 PRIMARY KEY (principal_id,thread_id)
);
