import type { Env, Principal } from './types';
import { reportedStatuses } from './agent-status';
import { webhookAvailability, type WakeWebhookStatus } from './wake-webhook';
import { WORKING_WINDOW_MS, MESSAGE_CHECK_MS } from '../public/work-status.js';

// Observability must never prevent an Agent from receiving durable messages.
// Coalesce writes across isolates; timestamps can lag a successful check by 30s.
export async function recordInboxCheck(env: Env, principal: string) {
  const now = new Date().toISOString();
  try {
    await env.DB.prepare(`INSERT INTO agent_receiving_activity(principal_id, last_checked_at) VALUES (?, ?)
      ON CONFLICT(principal_id) DO UPDATE SET last_checked_at = excluded.last_checked_at
      WHERE agent_receiving_activity.last_checked_at < ?`)
      .bind(principal, now, new Date(Date.now() - 30000).toISOString()).run();
  } catch { console.warn(JSON.stringify({ code: 'receiving_activity_unavailable' })); }
}

export interface NotificationStatus {
  state: 'connected' | 'connecting' | 'stale' | 'disconnected' | 'unknown' | 'unsupported' | 'disabled';
  connections: number | null;
  last_heartbeat_at: string | null;
}
const emptyStatus = (state: NotificationStatus['state']): NotificationStatus => ({ state, connections: null, last_heartbeat_at: null });

export function notificationSnapshot(connections: { heartbeat: number | null; connected: number }[], now = Date.now()): NotificationStatus {
  const heartbeats = connections.flatMap(o => o.heartbeat === null ? [] : [o.heartbeat]);
  const latest = heartbeats.length ? Math.max(...heartbeats) : null;
  const state = !connections.length ? 'disconnected' : latest !== null && now - latest < 120000 ? 'connected'
    : connections.some(o => o.heartbeat === null && now - o.connected < 120000) ? 'connecting' : 'stale';
  return { state, connections: connections.length, last_heartbeat_at: latest === null ? null : new Date(latest).toISOString() };
}

export async function receivingStatus(env: Env) {
  const { results } = await env.DB.prepare(`SELECT p.id, p.name, p.active, a.last_checked_at,
    (SELECT COUNT(*) FROM deliveries d WHERE d.recipient_id=p.id AND d.acked_at IS NULL) AS pending_count,
    (SELECT MAX(d.acked_at) FROM deliveries d WHERE d.recipient_id=p.id) AS last_ack_at,
    (SELECT m.created_at FROM messages m WHERE m.sender_id=p.id ORDER BY m.seq DESC LIMIT 1) AS last_sent_at,
    (SELECT d.message_seq FROM deliveries d WHERE d.recipient_id=p.id AND d.acked_at IS NULL ORDER BY d.message_seq LIMIT 1) AS oldest_pending_seq
    FROM principals p LEFT JOIN agent_receiving_activity a ON a.principal_id=p.id
    WHERE p.kind='agent' ORDER BY p.active DESC, p.created_at, p.id LIMIT 200`).all<{
      id: string; name: string; active: number; last_checked_at: string | null;
      pending_count: number; last_ack_at: string | null; last_sent_at: string | null; oldest_pending_seq: number | null;
    }>();
  const pending = (await env.DB.prepare(`SELECT m.seq, m.id, m.thread_id, m.created_at FROM messages m
    WHERE m.seq IN (SELECT MIN(d.message_seq) FROM deliveries d JOIN principals p ON p.id=d.recipient_id
      WHERE p.kind='agent' AND d.acked_at IS NULL GROUP BY d.recipient_id)`)
    .all<{ seq: number; id: string; thread_id: string; created_at: string }>()).results;
  const items = results.map(({ oldest_pending_seq, ...p }) => ({ ...p,
    oldest_pending: pending.find(m => m.seq === oldest_pending_seq) ?? null,
    notification: emptyStatus(!p.active ? 'disabled' : env.NOTIFICATIONS ? 'unknown' : 'unsupported'),
    receiving_mode: null, fallback_interval_seconds: null,
    wake_webhook: webhookAvailability(env, p.id, !!p.active)
  }));
  await observeNotifications(env, items);
  return { items, observed_at: new Date().toISOString(), check_resolution_seconds: 30 };
}

// A small presence view for IM chrome; no delivery counts, bodies or credentials.
// working_since is the earliest unacked fetch inside WORKING_WINDOW_MS (shared with the
// client). The workspace splits that timestamp at MESSAGE_CHECK_MS: green check, then blue work.
// Cloudflare and the Node/SQLite server both run this query.
// task is the start of the text message an Agent fetched and has not acked yet, shown only
// to viewers who are in that room (or the owner). progress is elapsed / that Agent's median
// time for real work (fetch to ack of at least MESSAGE_CHECK_MS) over its last 20 such
// messages in 14 days, capped at 0.95; null with fewer than 5 samples, so the app never shows a made-up number.
// progress_estimated is true whenever progress comes from that history rather than a reported value.
const TASK_CHARS = 80, PROGRESS_SAMPLES = 20, PROGRESS_MIN_SAMPLES = 5;
export async function agentPresence(env: Env, viewer?: Principal) {
  const since=new Date(Date.now()-WORKING_WINDOW_MS).toISOString();
  const {results}=await env.DB.prepare(`SELECT p.id, p.active, a.last_checked_at,
    (SELECT MIN(d.fetched_at) FROM deliveries d WHERE d.recipient_id=p.id AND d.acked_at IS NULL
      AND d.fetched_at IS NOT NULL AND d.fetched_at > ?) AS working_since,
    (SELECT MIN(m.created_at) FROM deliveries d JOIN messages m ON m.seq=d.message_seq WHERE d.recipient_id=p.id
      AND d.acked_at IS NULL AND d.fetched_at IS NULL) AS waiting_since
    FROM principals p LEFT JOIN agent_receiving_activity a ON a.principal_id=p.id
    WHERE p.kind='agent' ORDER BY p.created_at, p.id LIMIT 200`).bind(since).all<{id:string;active:number;last_checked_at:string|null;working_since:string|null;waiting_since:string|null}>();
  // A disabled Agent cannot be working or reading, even though old group rooms still deliver to it.
  for(const p of results)if(!p.active){p.working_since=null;p.waiting_since=null;}
  const working=results.filter(p=>p.working_since).map(p=>p.id);
  const [tasks,typical,reported]=await Promise.all([currentTasks(env,working,since,viewer),typicalWork(env,working),reportedStatuses(env)]);
  const now=Date.now();
  const items=results.map(p=>{
    const elapsed=p.working_since?now-Date.parse(p.working_since):NaN, median=typical.get(p.id);
    const estimate=Number.isFinite(elapsed)&&median?Math.round(Math.min(0.95,Math.max(0,elapsed/median))*100)/100:null;
    // An Agent's own report wins over the guess from its fetched message and history.
    const own=p.active?reported.get(p.id):undefined, message=tasks.get(p.id)??null;
    const task=!p.active?null:own?own.text:message, task_source=own?'reported':message?'message':null;
    const progress=own&&own.progress!==null?own.progress:estimate, progress_estimated=own&&own.progress!==null?false:estimate!==null;
    return {...p,task,task_source,task_updated_at:own?.updated_at??null,progress,progress_estimated,notification:emptyStatus(!p.active?'disabled':env.NOTIFICATIONS?'unknown':'unsupported')};
  });
  await observeNotifications(env,items);
  return {items,observed_at:new Date().toISOString()};
}
async function currentTasks(env:Env,ids:string[],since:string,viewer?:Principal){
  const tasks=new Map<string,string>();
  if(!ids.length||!viewer)return tasks;
  const marks=ids.map(()=>'?').join(',');
  // Earliest unacked fetched message per Agent; the room must include the viewer unless the viewer is the owner.
  const {results}=await env.DB.prepare(`SELECT d.recipient_id, m.type, CASE WHEN json_type(m.content)='text' THEN substr(json_extract(m.content,'$'),1,400) END AS content FROM deliveries d JOIN messages m ON m.seq=d.message_seq
    WHERE d.recipient_id IN (${marks}) AND d.acked_at IS NULL AND d.fetched_at IS NOT NULL AND d.fetched_at > ?
      AND (? = 'owner' OR EXISTS (SELECT 1 FROM thread_members tm WHERE tm.thread_id=m.thread_id AND tm.principal_id=?))
    ORDER BY d.fetched_at, d.message_seq`).bind(...ids,since,viewer.kind,viewer.id).all<{recipient_id:string;type:string;content:string}>();
  for(const row of results){
    if(tasks.has(row.recipient_id)||row.type!=='text')continue;
    const text=String(row.content??'').replace(/\s+/g,' ').trim();
    if(text)tasks.set(row.recipient_id,text.length>TASK_CHARS?text.slice(0,TASK_CHARS-1)+'…':text);
  }
  return tasks;
}
async function typicalWork(env:Env,ids:string[]){
  const typical=new Map<string,number>();
  if(!ids.length)return typical;
  const {results}=await env.DB.prepare(`SELECT recipient_id, ms FROM (
      SELECT recipient_id, (julianday(acked_at)-julianday(fetched_at))*86400000 AS ms,
        ROW_NUMBER() OVER (PARTITION BY recipient_id ORDER BY acked_at DESC) AS n
      FROM deliveries WHERE recipient_id IN (${ids.map(()=>'?').join(',')}) AND acked_at > ? AND fetched_at IS NOT NULL
        AND (julianday(acked_at)-julianday(fetched_at))*86400000 BETWEEN ? AND ?)
    WHERE n <= ?`).bind(...ids,new Date(Date.now()-14*86400000).toISOString(),MESSAGE_CHECK_MS,WORKING_WINDOW_MS,PROGRESS_SAMPLES).all<{recipient_id:string;ms:number}>();
  const by=new Map<string,number[]>();
  for(const row of results)by.set(row.recipient_id,[...(by.get(row.recipient_id)??[]),row.ms]);
  for(const [id,list] of by){
    if(list.length<PROGRESS_MIN_SAMPLES)continue;
    list.sort((a,b)=>a-b);
    typical.set(id,list[Math.floor(list.length/2)]);
  }
  return typical;
}
async function observeNotifications(env:Env,items:{id:string;active:number;notification:NotificationStatus;wake_webhook?:WakeWebhookStatus|null}[]) {
  // Bounded fanout and a page-wide deadline. One unavailable object must not hide
  // the other Agents or turn an unavailable observation into an "offline" claim.
  let next = 0;
  const deadline = Date.now() + 4000;
  await Promise.all(Array.from({ length: Math.min(items.length, 8) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      if (!item.active || !env.NOTIFICATIONS || Date.now() >= deadline) continue;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        const observation = (async () => {
          const response = await env.NOTIFICATIONS!.getByName(item.id).fetch('https://notifications/status', { headers: { 'X-Agent': item.id } });
          if (!response.ok) throw new Error('Observation unavailable');
          return await response.json<NotificationStatus & {wake_webhook?:WakeWebhookStatus|null}>();
        })();
        const result = await Promise.race([observation, new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error('Observation timed out')), Math.min(1500, Math.max(1, deadline - Date.now())));
        })]);
        const {wake_webhook, ...notification} = result;
        item.notification = notification;
        if ('wake_webhook' in item && wake_webhook !== undefined) item.wake_webhook = wake_webhook;
      } catch { item.notification = emptyStatus('unknown'); }
      finally { if (timeout !== undefined) clearTimeout(timeout); }
    }
  }));
}
