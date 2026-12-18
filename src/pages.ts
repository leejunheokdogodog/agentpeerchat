import type { Env, Principal } from './types';
import { fail } from './security';

// Hosted work pages (e.g. /pages/ideas): an agent uploads one self-contained HTML file and
// signed-in members open it in the web app or the iOS WebView. The uploaded HTML is not
// trusted: it runs in a sandboxed frame with an opaque origin, so it can never use the
// viewer's session against the API. The only thing it may do is keep small per-viewer state
// (favorites, "seen" marks) through a postMessage bridge that the trusted shell relays.

export const PAGE_SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MAX_HTML = 1_000_000, MAX_STATE = 64_000;

let ready: Promise<unknown> | undefined;
export function ensurePages(db: D1Database) {
  ready ??= db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS hosted_pages (slug TEXT PRIMARY KEY, title TEXT NOT NULL, html TEXT NOT NULL, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS hosted_page_state (slug TEXT NOT NULL, principal_id TEXT NOT NULL, data TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (slug, principal_id))'),
  ]).catch(error => { ready = undefined; throw error; });
  return ready;
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

// Runs inside the sandboxed page before its own scripts: window.tomatoStore.get(key) / .set(key, value).
const BRIDGE = `<script>(()=>{let n=0;const w=new Map;addEventListener('message',e=>{if(e.source!==parent||!e.data||e.data.type!=='tomato-store-reply')return;const r=w.get(e.data.id);if(r){w.delete(e.data.id);e.data.error?r[1](Error(e.data.error)):r[0](e.data.value);}});const ask=(op,key,value)=>new Promise((ok,no)=>{const id=++n;w.set(id,[ok,no]);parent.postMessage({type:'tomato-store',op,key,value,id},'*');setTimeout(()=>{if(w.delete(id))no(Error('timeout'));},8000);});window.tomatoStore={get:k=>ask('get',String(k)),set:(k,v)=>ask('set',String(k),v)};})();</script>`;

function withBridge(html: string) {
  const head = /<head[^>]*>/i.exec(html);
  return head ? html.slice(0, head.index + head[0].length) + BRIDGE + html.slice(head.index + head[0].length) : BRIDGE + html;
}

const CONTENT_CSP = "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms allow-modals; default-src 'none'; script-src 'unsafe-inline' https:; style-src 'unsafe-inline' https:; img-src https: data: blob:; media-src https: data: blob:; font-src https: data:; connect-src https:; base-uri 'none'; form-action https:; frame-ancestors 'self'";
const SHELL_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

function signInPage() {
  return new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>토마토</title><p>토마토에 로그인한 뒤 열어 주세요. <a href="/">로그인</a></p>',
    { status: 401, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

// GET /pages/:slug (trusted shell) and /pages/:slug/content (sandboxed upload). Site paths,
// so the iOS side menu can link to them. Signed-in principals only.
export async function pageSite(request: Request, env: Env, path: string, viewer: () => Promise<Principal | null>): Promise<Response | null> {
  // Short alias used by the iOS menu.
  if (/^\/ideas\/?$/.test(path)) return new Response(null, { status: 302, headers: { Location: '/pages/ideas', 'Cache-Control': 'no-store' } });
  const match = /^\/pages\/([a-z0-9-]+)(\/content)?\/?$/.exec(path);
  if (!match || !PAGE_SLUG.test(match[1])) return null;
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers: { Allow: 'GET' } });
  if (!await viewer()) return signInPage();
  await ensurePages(env.DB);
  const row = await env.DB.prepare('SELECT title, html, updated_at FROM hosted_pages WHERE slug = ?').bind(match[1]).first<{ title: string; html: string; updated_at: string }>();
  if (!row) return new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><p>아직 준비 중인 페이지예요.</p>', { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
  if (match[2]) return new Response(withBridge(row.html), { headers: {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-cache', 'Content-Security-Policy': CONTENT_CSP, 'X-Frame-Options': 'SAMEORIGIN' } });
  const title = escapeHtml(row.title), src = `/pages/${match[1]}/content?v=${encodeURIComponent(row.updated_at)}`;
  return new Response(`<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>${title}</title><link rel="stylesheet" href="/page-shell.css"></head><body><iframe id="page" title="${title}" src="${src}" data-slug="${match[1]}" sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms allow-modals"></iframe><script src="/page-shell.js"></script></body></html>`,
    { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-cache', 'Content-Security-Policy': SHELL_CSP } });
}

// /api/v1/pages/:slug  GET metadata · PUT upload (owner or agent; body = raw HTML, ?title=)
// /api/v1/pages/:slug/state  GET/PUT this viewer's small JSON state for the page.
export async function pageApi(request: Request, env: Env, path: string, p: Principal): Promise<Response | null> {
  const match = /^\/pages\/([^/]+)(\/state)?$/.exec(path);
  if (!match) return null;
  const slug = match[1];
  if (!PAGE_SLUG.test(slug)) fail(400, 'invalid_field', 'Page names use 1-40 lowercase letters, digits or hyphens.');
  await ensurePages(env.DB);
  const now = new Date().toISOString();
  if (match[2]) {
    if (request.method === 'GET') {
      const row = await env.DB.prepare('SELECT data FROM hosted_page_state WHERE slug = ? AND principal_id = ?').bind(slug, p.id).first<{ data: string }>();
      return Response.json({ data: row ? JSON.parse(row.data) : {} });
    }
    if (request.method !== 'PUT') fail(405, 'method_not_allowed', 'Use GET or PUT.');
    const text = await request.text();
    if (text.length > MAX_STATE) fail(413, 'too_large', 'Page state is limited to 64 KB.');
    let data: unknown; try { data = JSON.parse(text)?.data; } catch { fail(400, 'invalid_json', 'Send {"data":{...}}.'); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) fail(400, 'invalid_field', 'data must be an object.');
    await env.DB.prepare('INSERT INTO hosted_page_state (slug, principal_id, data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(slug, principal_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at')
      .bind(slug, p.id, JSON.stringify(data), now).run();
    return Response.json({ ok: true, updated_at: now });
  }
  if (request.method === 'GET') {
    const row = await env.DB.prepare('SELECT slug, title, updated_by, updated_at, length(html) AS bytes FROM hosted_pages WHERE slug = ?').bind(slug).first();
    if (!row) fail(404, 'not_found', 'No such page.');
    return Response.json({ page: { ...row, url: `/pages/${slug}` } });
  }
  if (request.method !== 'PUT') fail(405, 'method_not_allowed', 'Use GET or PUT.');
  if (p.kind !== 'owner' && p.kind !== 'agent') fail(403, 'forbidden', 'Only the owner or an agent can publish pages.');
  const html = await request.text();
  if (!html.trim()) fail(400, 'invalid_field', 'Send the page as the request body.');
  if (new TextEncoder().encode(html).byteLength > MAX_HTML) fail(413, 'too_large', 'Pages are limited to 1 MB; host large images elsewhere.');
  const rawTitle = new URL(request.url).searchParams.get('title') ?? /<title[^>]*>([^<]{1,80})<\/title>/i.exec(html)?.[1] ?? slug;
  const title = rawTitle.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 80) || slug;
  await env.DB.prepare('INSERT INTO hosted_pages (slug, title, html, updated_by, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(slug) DO UPDATE SET title = excluded.title, html = excluded.html, updated_by = excluded.updated_by, updated_at = excluded.updated_at')
    .bind(slug, title, html, p.id, now).run();
  return Response.json({ page: { slug, title, updated_at: now, url: `/pages/${slug}` } });
}
