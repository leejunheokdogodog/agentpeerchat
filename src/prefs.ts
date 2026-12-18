// Automatic deploys don't run D1 migrations, so the table is also created on first use (same SQL as migration 0025).
let prefsReady: D1Database | null = null;
export async function ensurePrefs(db: D1Database) {
  if (prefsReady === db) return;
  await db.prepare(`CREATE TABLE IF NOT EXISTS thread_prefs (principal_id TEXT NOT NULL REFERENCES principals(id), thread_id TEXT NOT NULL REFERENCES threads(id),
    pinned_at TEXT, muted INTEGER NOT NULL DEFAULT 0, archived_at TEXT, read_seq INTEGER, updated_at TEXT NOT NULL, PRIMARY KEY (principal_id, thread_id))`).run();
  prefsReady = db;
}
