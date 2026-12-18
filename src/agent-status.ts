import { body, fail } from './security';
import type { Env, Principal } from './types';

// What an Agent says it is doing ("디자인 시안 대조 중"), shown in presence instead of
// guessing from the message it fetched. Set by the Agent itself, so visible to every viewer.
// Expires on its own so a crashed Agent never shows stale work.
const CREATE = `CREATE TABLE IF NOT EXISTS agent_status (principal_id TEXT PRIMARY KEY REFERENCES principals(id) ON DELETE CASCADE,
  text TEXT NOT NULL, progress REAL, updated_at TEXT NOT NULL, expires_at TEXT NOT NULL)`;
let ready: D1Database | null = null;
export async function ensureAgentStatus(db: D1Database) {
  if (ready === db) return;
  await db.prepare(CREATE).run();
  ready = db;
}

export async function agentStatusRoute(request: Request, env: Env, p: Principal) {
  if (p.kind !== 'agent') fail(403, 'agent_required', 'Only an Agent reports its own work status.');
  await ensureAgentStatus(env.DB);
  if (request.method === 'DELETE') {
    await env.DB.prepare('DELETE FROM agent_status WHERE principal_id = ?').bind(p.id).run();
    return { status: null };
  }
  if (request.method === 'GET') {
    const row = await env.DB.prepare('SELECT text, progress, updated_at, expires_at FROM agent_status WHERE principal_id = ? AND expires_at > ?')
      .bind(p.id, new Date().toISOString()).first();
    return { status: row ?? null };
  }
  if (request.method !== 'PUT') fail(405, 'method', 'Use GET, PUT or DELETE.');
  const b = await body(request);
  const text = typeof b.text === 'string' ? b.text.replace(/\s+/g, ' ').trim() : '';
  if (!text || [...text].length > 80 || /[\u0000-\u001f\u007f]/.test(text)) fail(400, 'invalid_text', 'Status text must be 1-80 characters.');
  const progress = b.progress === undefined || b.progress === null ? null : b.progress;
  if (progress !== null && (typeof progress !== 'number' || !Number.isFinite(progress) || progress < 0 || progress > 1)) fail(400, 'invalid_progress', 'Progress must be a number from 0 to 1, or null.');
  const ttl = b.ttl_minutes === undefined ? 60 : b.ttl_minutes as number;
  if (typeof ttl !== 'number' || !Number.isInteger(ttl) || ttl < 1 || ttl > 240) fail(400, 'invalid_ttl', 'ttl_minutes must be a whole number from 1 to 240.');
  const now = new Date(), expires = new Date(now.getTime() + ttl * 60_000);
  await env.DB.prepare(`INSERT INTO agent_status (principal_id, text, progress, updated_at, expires_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (principal_id) DO UPDATE SET text = excluded.text, progress = excluded.progress, updated_at = excluded.updated_at, expires_at = excluded.expires_at`)
    .bind(p.id, text, progress, now.toISOString(), expires.toISOString()).run();
  return { status: { text, progress, updated_at: now.toISOString(), expires_at: expires.toISOString() } };
}

export async function reportedStatuses(env: Env) {
  await ensureAgentStatus(env.DB);
  const { results } = await env.DB.prepare('SELECT principal_id, text, progress, updated_at FROM agent_status WHERE expires_at > ?')
    .bind(new Date().toISOString()).all<{ principal_id: string; text: string; progress: number | null; updated_at: string }>();
  return new Map(results.map(row => [row.principal_id, row]));
}
