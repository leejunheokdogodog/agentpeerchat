import type { Env, Principal } from './types';
import { body, fail, id, str } from './security';

// Upload calendar (e.g. the @chefmongpi Reels schedule). One row per episode of a channel.
// Signed-in members read it; the owner and agents add episodes and move them through the
// statuses. Times are stored as UTC ISO strings; clients show them in KST.
//
// GET    /api/v1/calendar?channel=&from=&to=   list (from/to filter publish_at; unscheduled rows always included;
//                                               at most 500, truncated:true means narrow the range)
// GET    /api/v1/calendar?episode=N            that one episode (items: [] when absent)
// POST   /api/v1/calendar                       add {episode, title, channel?, publish_at?, status?, assignee?, uploader?, memo?, post_url?}
//        assignee = 제작 담당, uploader = 예약/업로드 담당
// PATCH  /api/v1/calendar/:id                   change any of those fields; send {revision} to fail with 409 on a stale edit
// DELETE /api/v1/calendar/:id                   owner or the member who added it

export const STATUSES = ['producing', 'revising', 'reviewed', 'scheduled', 'failed', 'published'] as const;
export type Status = typeof STATUSES[number];
export const STATUS_LABELS: Record<Status, string> = {
  producing: '제작중', revising: '수정중', reviewed: '검수완료', scheduled: '예약완료', failed: '예약실패', published: '업로드완료',
};
const ALIASES: Record<string, Status> = Object.fromEntries(
  STATUSES.flatMap(s => [[s, s], [STATUS_LABELS[s], s]] as [string, Status][]));

const CHANNEL = /^[a-z0-9._]{1,30}$/;
const DEFAULT_CHANNEL = 'chefmongpi';
const MAX_MEMO = 2000;
const LIST_LIMIT = 500;

interface Row {
  id: string; channel: string; episode: number; title: string; publish_at: string | null; status: Status;
  assignee: string | null; uploader: string | null; memo: string; post_url: string | null; revision: number;
  created_by: string; updated_by: string; created_at: string; updated_at: string;
}

let ready: Promise<unknown> | undefined;
// Auto-deploy does not run D1 migrations, so the table is created on first use (like pages.ts).
export function ensureCalendar(db: D1Database) {
  ready ??= db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS upload_schedule (
      id TEXT PRIMARY KEY, channel TEXT NOT NULL, episode INTEGER NOT NULL, title TEXT NOT NULL,
      publish_at TEXT, status TEXT NOT NULL, assignee TEXT, uploader TEXT, memo TEXT NOT NULL DEFAULT '', post_url TEXT,
      revision INTEGER NOT NULL DEFAULT 1, created_by TEXT NOT NULL, updated_by TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE (channel, episode))`),
    db.prepare('CREATE INDEX IF NOT EXISTS upload_schedule_time ON upload_schedule (channel, publish_at)'),
  ]).catch(error => { ready = undefined; throw error; });
  return ready;
}

const view = (row: Row) => ({ ...row, status_label: STATUS_LABELS[row.status] ?? row.status });

function status(value: unknown): Status {
  const key = typeof value === 'string' ? ALIASES[value.trim()] : undefined;
  if (!key) fail(400, 'invalid_field', `status must be one of: ${STATUSES.map(s => `${s} (${STATUS_LABELS[s]})`).join(', ')}.`);
  return key;
}
function episode(value: unknown) {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1 || n > 100000) fail(400, 'invalid_field', 'episode must be a positive whole number.');
  return n;
}
const ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|([+-])(\d{2}):(\d{2}))$/;
function time(value: unknown) {
  if (value === null || value === '') return null;
  // Require an explicit zone so "18:00" is never guessed as UTC or KST.
  const m = typeof value === 'string' ? ISO.exec(value.trim()) : null;
  if (!m) fail(400, 'invalid_field', 'publish_at must be ISO 8601 with a zone, e.g. 2026-12-28T18:00:00+09:00.');
  // Date() silently rolls 2027-02-29 over to March 1; check every field ourselves.
  const [y, mo, d, h, mi, sec] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? '0'].map(Number);
  const days = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  if (mo < 1 || mo > 12 || d < 1 || d > days || h > 23 || mi > 59 || sec > 59 ||
      (m[7] !== 'Z' && (Number(m[10]) > 59 || Number(m[9]) * 60 + Number(m[10]) > 14 * 60)))
    fail(400, 'invalid_field', 'publish_at is not a real date and time.');
  const date = new Date(value as string);
  if (Number.isNaN(date.getTime())) fail(400, 'invalid_field', 'publish_at is not a real date and time.');
  return date.toISOString();
}
function url(value: unknown) {
  if (value === null || value === '') return null;
  const text = str(value, 'post_url', 500);
  let parsed: URL; try { parsed = new URL(text); } catch { fail(400, 'invalid_field', 'post_url must be an https link.'); }
  if (parsed.protocol !== 'https:') fail(400, 'invalid_field', 'post_url must be an https link.');
  return parsed.href;
}
function memo(value: unknown) {
  if (value === null) return '';
  if (typeof value !== 'string' || value.length > MAX_MEMO) fail(400, 'invalid_field', `memo must be text of at most ${MAX_MEMO} characters.`);
  return value.trim();
}
async function member(env: Env, value: unknown, field = 'assignee') {
  if (value === null || value === '') return null;
  const who = str(value, field, 80);
  const row = await env.DB.prepare('SELECT id FROM principals WHERE id = ? AND active = 1').bind(who).first();
  if (!row) fail(400, 'invalid_field', `${field} must be an active member id.`);
  return who;
}
function channel(value: unknown) {
  if (value === undefined || value === null || value === '') return DEFAULT_CHANNEL;
  const text = String(value).trim().replace(/^@/, '').toLowerCase();
  if (!CHANNEL.test(text)) fail(400, 'invalid_field', 'channel must be an account name like chefmongpi.');
  return text;
}
function writer(p: Principal) {
  if (p.kind !== 'owner' && p.kind !== 'agent') fail(403, 'forbidden', 'Only the owner or an agent can edit the upload calendar.');
}
const duplicate = (error: unknown) => /UNIQUE|constraint/i.test(String((error as Error)?.message ?? error));

export async function calendarApi(request: Request, env: Env, path: string, p: Principal): Promise<Response | null> {
  const match = /^\/calendar(?:\/([^/]+))?$/.exec(path);
  if (!match) return null;
  await ensureCalendar(env.DB);
  const method = request.method, now = new Date().toISOString();
  if (!match[1]) {
    if (method === 'GET') {
      const q = new URL(request.url).searchParams;
      const ch = channel(q.get('channel'));
      if (q.get('episode') !== null) {
        const row = await env.DB.prepare('SELECT * FROM upload_schedule WHERE channel = ? AND episode = ?').bind(ch, episode(q.get('episode'))).first<Row>();
        return Response.json({ channel: ch, items: row ? [view(row)] : [], truncated: false }, { headers: { 'Cache-Control': 'no-store' } });
      }
      const from = q.get('from') ? time(q.get('from')) : null, to = q.get('to') ? time(q.get('to')) : null;
      const { results } = await env.DB.prepare(`SELECT * FROM upload_schedule WHERE channel = ?
        AND (publish_at IS NULL OR ((? IS NULL OR publish_at >= ?) AND (? IS NULL OR publish_at < ?)))
        ORDER BY publish_at IS NULL, publish_at, episode LIMIT ?`).bind(ch, from, from, to, to, LIST_LIMIT + 1).all<Row>();
      // Narrow with from/to (or ?episode=) when truncated is true.
      return Response.json({ channel: ch, statuses: STATUSES.map(s => ({ key: s, label: STATUS_LABELS[s] })),
        items: results.slice(0, LIST_LIMIT).map(view), truncated: results.length > LIST_LIMIT }, { headers: { 'Cache-Control': 'no-store' } });
    }
    if (method !== 'POST') fail(405, 'method_not_allowed', 'Use GET or POST.');
    writer(p);
    const b = await body(request);
    const row: Row = {
      id: id('sch'), channel: channel(b.channel), episode: episode(b.episode), title: str(b.title, 'title', 80),
      publish_at: b.publish_at === undefined ? null : time(b.publish_at),
      status: b.status === undefined ? 'producing' : status(b.status),
      assignee: b.assignee === undefined ? null : await member(env, b.assignee),
      uploader: b.uploader === undefined ? null : await member(env, b.uploader, 'uploader'),
      memo: b.memo === undefined ? '' : memo(b.memo), post_url: b.post_url === undefined ? null : url(b.post_url),
      revision: 1, created_by: p.id, updated_by: p.id, created_at: now, updated_at: now,
    };
    try {
      await env.DB.prepare(`INSERT INTO upload_schedule (id, channel, episode, title, publish_at, status, assignee, uploader, memo, post_url,
        revision, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`)
        .bind(row.id, row.channel, row.episode, row.title, row.publish_at, row.status, row.assignee, row.uploader, row.memo, row.post_url,
          row.created_by, row.updated_by, row.created_at, row.updated_at).run();
    } catch (error) {
      if (duplicate(error)) fail(409, 'duplicate_episode', `Episode ${row.episode} of @${row.channel} is already on the calendar.`);
      throw error;
    }
    return Response.json({ item: view(row) }, { status: 201 });
  }
  const current = await env.DB.prepare('SELECT * FROM upload_schedule WHERE id = ?').bind(match[1]).first<Row>();
  if (!current) fail(404, 'not_found', 'No such calendar entry.');
  if (method === 'GET') return Response.json({ item: view(current) }, { headers: { 'Cache-Control': 'no-store' } });
  if (method === 'DELETE') {
    if (p.kind !== 'owner' && p.id !== current.created_by) fail(403, 'forbidden', 'Only the owner or the member who added it can delete it.');
    await env.DB.prepare('DELETE FROM upload_schedule WHERE id = ?').bind(current.id).run();
    return Response.json({ ok: true });
  }
  if (method !== 'PATCH') fail(405, 'method_not_allowed', 'Use GET, PATCH or DELETE.');
  writer(p);
  const b = await body(request);
  if (b.revision !== undefined && b.revision !== current.revision) fail(409, 'changed', 'Someone changed this entry; reload and try again.');
  const next: Row = { ...current };
  if (b.channel !== undefined) next.channel = channel(b.channel);
  if (b.episode !== undefined) next.episode = episode(b.episode);
  if (b.title !== undefined) next.title = str(b.title, 'title', 80);
  if (b.publish_at !== undefined) next.publish_at = time(b.publish_at);
  if (b.status !== undefined) next.status = status(b.status);
  if (b.assignee !== undefined) next.assignee = await member(env, b.assignee);
  if (b.uploader !== undefined) next.uploader = await member(env, b.uploader, 'uploader');
  if (b.memo !== undefined) next.memo = memo(b.memo);
  if (b.post_url !== undefined) next.post_url = url(b.post_url);
  next.revision = current.revision + 1; next.updated_by = p.id; next.updated_at = now;
  let changes = 0;
  try {
    changes = (await env.DB.prepare(`UPDATE upload_schedule SET channel = ?, episode = ?, title = ?, publish_at = ?, status = ?,
      assignee = ?, uploader = ?, memo = ?, post_url = ?, revision = ?, updated_by = ?, updated_at = ? WHERE id = ? AND revision = ?`)
      .bind(next.channel, next.episode, next.title, next.publish_at, next.status, next.assignee, next.uploader, next.memo, next.post_url,
        next.revision, next.updated_by, next.updated_at, current.id, current.revision).run()).meta.changes;
  } catch (error) {
    if (duplicate(error)) fail(409, 'duplicate_episode', `Episode ${next.episode} of @${next.channel} is already on the calendar.`);
    throw error;
  }
  if (!changes) fail(409, 'changed', 'Someone changed this entry; reload and try again.');
  return Response.json({ item: view(next) });
}
