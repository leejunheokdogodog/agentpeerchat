// Self-counted server usage, so the owner is warned before hitting a plan limit without
// any Cloudflare API token. API requests are sampled (1 in USAGE_SAMPLE adds USAGE_SAMPLE)
// to keep writes low; database size comes from D1's own size_after metadata.
// Static files are served by the assets binding and are not billed as Worker requests.
export const USAGE_SAMPLE = 20;
export const WARN_RATIO = 0.8;
export const PLAN_LIMITS = {
  // Workers Paid: 10M requests a month included; D1 includes 5 GB of storage.
  paid: { requests: 10_000_000, period: 'month', storageBytes: 5_000_000_000 },
  // Workers Free: 100k requests a day; a free D1 database holds up to 500 MB.
  free: { requests: 100_000, period: 'day', storageBytes: 500_000_000 }
} as const;
export type Plan = keyof typeof PLAN_LIMITS;

const CREATE = 'CREATE TABLE IF NOT EXISTS usage_counters(day TEXT PRIMARY KEY, requests INTEGER NOT NULL DEFAULT 0, db_bytes INTEGER)';
const BUMP = 'INSERT INTO usage_counters(day, requests) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET requests = requests + excluded.requests';

export async function countRequest(db: D1Database, now = new Date(), random = Math.random): Promise<void> {
  if (random() * USAGE_SAMPLE >= 1) return;
  const day = now.toISOString().slice(0, 10);
  let result;
  try { result = await db.prepare(BUMP).bind(day, USAGE_SAMPLE).run(); }
  catch { await db.prepare(CREATE).run(); result = await db.prepare(BUMP).bind(day, USAGE_SAMPLE).run(); }
  const size = Number((result.meta as { size_after?: number } | undefined)?.size_after || 0);
  if (size > 0) await db.prepare('UPDATE usage_counters SET db_bytes = ? WHERE day = ?').bind(size, day).run();
}

export function planOf(value: unknown): Plan { return value === 'free' ? 'free' : 'paid'; }

export async function usageReport(db: D1Database, plan: Plan, now = new Date()) {
  const limits = PLAN_LIMITS[plan], day = now.toISOString().slice(0, 10), month = day.slice(0, 7);
  let rows: { day: string; requests: number; db_bytes: number | null }[] = [];
  try {
    rows = (await db.prepare('SELECT day, requests, db_bytes FROM usage_counters WHERE day >= ? ORDER BY day')
      .bind(`${month}-01`).all<{ day: string; requests: number; db_bytes: number | null }>()).results;
  } catch { rows = []; }
  const requests = limits.period === 'day' ? (rows.find(r => r.day === day)?.requests || 0) : rows.reduce((sum, r) => sum + r.requests, 0);
  const dbBytes = [...rows].reverse().find(r => r.db_bytes)?.db_bytes || 0;
  const items = [
    { key: 'requests', label: limits.period === 'day' ? '오늘 요청 수' : '이번 달 요청 수', used: requests, limit: limits.requests },
    { key: 'storage', label: '데이터베이스 용량', used: dbBytes, limit: limits.storageBytes }
  ].map(item => ({ ...item, ratio: item.limit ? item.used / item.limit : 0 }));
  return { plan, period: limits.period, sample: USAGE_SAMPLE, items, warnings: items.filter(item => item.ratio >= WARN_RATIO).map(item => item.key) };
}
