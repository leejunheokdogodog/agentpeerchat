// Automatic deploys don't run D1 migrations, so the table is also created on first use (same SQL as migration 0025).
let prefsReady: D1Database | null = null;
export async function ensurePrefs(db: D1Database) {
  if (prefsReady === db) return;
  await db.prepare(`CREATE TABLE IF NOT EXISTS thread_prefs (principal_id TEXT NOT NULL REFERENCES principals(id), thread_id TEXT NOT NULL REFERENCES threads(id),
    pinned_at TEXT, muted INTEGER NOT NULL DEFAULT 0, archived_at TEXT, read_seq INTEGER, updated_at TEXT NOT NULL, PRIMARY KEY (principal_id, thread_id))`).run();
  await moveOldMutes(db);
  prefsReady = db;
}

// #42 briefly kept iOS mutes in ios_muted_threads. Copy any into thread_prefs once and empty
// the old table, so a later unmute in thread_prefs is never overwritten. No table: nothing to move.
export async function moveOldMutes(db: D1Database) {
  try {
    await db.batch([
      db.prepare(`INSERT INTO thread_prefs (principal_id, thread_id, muted, updated_at)
        SELECT principal_id, thread_id, 1, ? FROM ios_muted_threads WHERE true
        ON CONFLICT (principal_id, thread_id) DO UPDATE SET muted = 1, updated_at = excluded.updated_at`).bind(new Date().toISOString()),
      db.prepare('DELETE FROM ios_muted_threads')
    ]);
  } catch (error) {
    if (!/no such table/i.test(String((error as Error)?.message ?? error))) throw error;
  }
}

export async function setMuted(db: D1Database, principal: string, thread: string, muted: boolean) {
  await ensurePrefs(db);
  await db.prepare(`INSERT INTO thread_prefs (principal_id, thread_id, muted, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (principal_id, thread_id) DO UPDATE SET muted = excluded.muted, updated_at = excluded.updated_at`)
    .bind(principal, thread, muted ? 1 : 0, new Date().toISOString()).run();
}
