import { scheduleIOS } from './apns';
import { pushPreview } from './push-preview';
import type { Env, Principal } from './types';
import { D1MessageStore } from './store';
import { fail, hash } from './security';
import { notifyAgents, notifyBrowsers } from './realtime';
import { notifyPush } from './push';
import { enqueueWakeWebhooks } from './wake-webhook';
import { checkReceiverFence, directHints } from './receiver';

// D1 stores media in one row (2 MB row limit), so stay just below it.
const MAX_BYTES = 1_900_000;
const PHOTO_NOTE = 'A photo was sent. Fetch the url with your access key.';
const FILE_NOTE = 'A file was sent. Fetch the url with your access key.';
const SAFE_IMAGE = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
// Voice messages (the iOS app records AAC in an M4A container as audio/mp4) play in place.
export const INLINE_AUDIO = new Set(['audio/mp4', 'audio/x-m4a', 'audio/aac', 'audio/mpeg']);

type ThreadRow = { id: string; kind: string; photo_id?: string | null; photo_updated_at?: string | null };
type Member = Principal;

export function decorateThread<T extends Record<string, unknown>>(thread: T) {
  const updated = thread.photo_updated_at;
  const photoId = thread.photo_id;
  const { photo_id: _photo, photo_updated_at: _updated, ...rest } = thread;
  const id = String(thread.id ?? '');
  return {
    ...rest,
    ...(typeof updated === 'string' && updated && typeof photoId === 'string' && photoId
      ? { photo_url: `/api/v1/threads/${id}/photo?v=${encodeURIComponent(updated)}` }
      : {})
  };
}

function sniff(bytes: Uint8Array): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png';
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]) === 'WEBP') return 'image/webp';
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return 'image/gif';
  return null;
}

async function readImage(request: Request) {
  const declared = (request.headers.get('Content-Type') ?? '').split(';')[0].trim().toLowerCase();
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(declared)) fail(415, 'content_type', 'Use a JPEG, PNG, WebP, or GIF photo.');
  if (Number(request.headers.get('Content-Length') ?? 0) > MAX_BYTES) fail(413, 'body_too_large', 'Photos must be 1.9 MB or smaller.');
  const reader = request.body?.getReader();
  if (!reader) fail(400, 'invalid_image', 'Choose a photo.');
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) { await reader.cancel(); fail(413, 'body_too_large', 'Photos must be 1.9 MB or smaller.'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  if (!size) fail(400, 'invalid_image', 'Choose a photo.');
  const type = sniff(bytes);
  if (!type || type !== declared) fail(400, 'invalid_image', 'The file is not a valid JPEG, PNG, WebP, or GIF photo.');
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
  return { bytes, type, digest };
}

function asBytes(value: ArrayBuffer | Uint8Array | null | undefined) {
  if (!value) fail(404, 'not_found', 'Photo not found.');
  return value instanceof Uint8Array ? value : new Uint8Array(value);
}

async function loadThread(env: Env, threadId: string, principal: Principal) {
  const thread = await env.DB.prepare('SELECT * FROM threads WHERE id = ?').bind(threadId).first<ThreadRow>();
  if (!thread) fail(404, 'not_found', 'Thread not found.');
  if (principal.kind === 'agent') {
    const member = await env.DB.prepare('SELECT 1 FROM thread_members WHERE thread_id = ? AND principal_id = ?').bind(threadId, principal.id).first();
    if (!member) fail(404, 'not_found', 'Thread not found.');
  }
  const members = (await env.DB.prepare(`SELECT p.* FROM thread_members tm JOIN principals p ON p.id = tm.principal_id WHERE tm.thread_id = ? ORDER BY p.created_at, p.id`).bind(threadId).all<Member>()).results;
  return { thread, members };
}

function captionOf(url: URL) {
  const raw = url.searchParams.get('caption');
  if (raw == null || !raw.trim()) return '';
  const caption = raw.trim();
  if ([...caption].length > 300) fail(400, 'invalid_field', 'caption must be at most 300 characters.');
  return caption;
}

function attachmentName(url: URL) {
  const raw = url.searchParams.get('name') ?? '';
  const name = raw.replace(/[\u0000-\u001f\\/]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!name) fail(400, 'invalid_field', 'name must be a nonempty file name.');
  return name;
}
function contentDisposition(name: string, kind: 'attachment' | 'inline' = 'attachment') {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '') || 'file';
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
// Only real audio plays in place: the bytes must match the declared type, otherwise the file is stored as a plain download.
const text4 = (b: Uint8Array, at: number) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);
// Walks ISO-BMFF boxes (moov > trak > mdia > hdlr) and collects track handler types such as 'soun' and 'vide'.
function mp4Handlers(b: Uint8Array, from = 0, to = b.length, out = new Set<string>(), depth = 0) {
  for (let at = from; at + 8 <= to && depth < 6;) {
    let size = ((b[at] << 24) >>> 0) + (b[at + 1] << 16) + (b[at + 2] << 8) + b[at + 3], header = 8;
    const type = text4(b, at + 4);
    if (size === 1) { if (at + 16 > to) break; size = Number(new DataView(b.buffer, b.byteOffset + at + 8, 8).getBigUint64(0)); header = 16; }
    else if (size === 0) size = to - at;
    if (size < header || at + size > to) break;
    if (type === 'moov' || type === 'trak' || type === 'mdia') mp4Handlers(b, at + header, at + size, out, depth + 1);
    else if (type === 'hdlr' && size >= header + 12) out.add(text4(b, at + header + 8));
    at += size;
  }
  return out;
}
// A real MPEG-1/2 audio frame header (MP3 and friends); ADTS AAC has layer bits 00 and is rejected here.
function mpegFrame(b: Uint8Array, at: number) {
  if (at + 4 > b.length || b[at] !== 0xff || (b[at + 1] & 0xe0) !== 0xe0) return false;
  const version = (b[at + 1] >> 3) & 3, layer = (b[at + 1] >> 1) & 3, bitrate = b[at + 2] >> 4, rate = (b[at + 2] >> 2) & 3;
  return version !== 1 && layer !== 0 && bitrate !== 0 && bitrate !== 15 && rate !== 3;
}
function isAudio(bytes: Uint8Array, type: string) {
  if (type === 'audio/mp4' || type === 'audio/x-m4a') {
    if (bytes.length < 12 || text4(bytes, 4) !== 'ftyp') return false;
    const handlers = mp4Handlers(bytes);
    return handlers.has('soun') && !handlers.has('vide');
  }
  if (type === 'audio/aac') return bytes.length >= 7 && bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0;
  if (type === 'audio/mpeg') {
    let at = 0;
    if (bytes.length >= 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) at = 10 + ((bytes[6] & 0x7f) << 21 | (bytes[7] & 0x7f) << 14 | (bytes[8] & 0x7f) << 7 | (bytes[9] & 0x7f));
    return mpegFrame(bytes, at);
  }
  return false;
}
async function readBounded(request: Request) {
  if (Number(request.headers.get('Content-Length') ?? 0) > MAX_BYTES) fail(413, 'body_too_large', 'Files must be 1.9 MB or smaller.');
  const reader = request.body?.getReader();
  if (!reader) fail(400, 'invalid_file', 'Choose a file.');
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) { await reader.cancel(); fail(413, 'body_too_large', 'Files must be 1.9 MB or smaller.'); }
    chunks.push(value);
  }
  if (!size) fail(400, 'invalid_file', 'Choose a file.');
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  const declared = (request.headers.get('Content-Type') ?? 'application/octet-stream').split(';')[0].trim().toLowerCase() || 'application/octet-stream';
  const unsafe = declared === 'text/html' || declared === 'image/svg+xml' || declared.includes('script') || (INLINE_AUDIO.has(declared) && !isAudio(bytes, declared));
  const type = unsafe ? 'application/octet-stream' : declared;
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
  return { bytes, type, digest };
}
async function serve(env: Env, id: string, range?: string | null) {
  const row = await env.DB.prepare('SELECT content_type, data, name FROM media WHERE id = ?').bind(id).first<{ content_type: string; data: ArrayBuffer | Uint8Array | null; name: string | null }>();
  if (!row) fail(404, 'not_found', 'Photo not found.');
  const headers: Record<string, string> = { 'Content-Type': row.content_type, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' };
  const audio = INLINE_AUDIO.has(row.content_type), bytes = asBytes(row.data);
  if (!SAFE_IMAGE.has(row.content_type)) headers['Content-Disposition'] = contentDisposition(row.name || 'file', audio ? 'inline' : 'attachment');
  if (!audio) return new Response(bytes, { headers });
  // Safari only plays <audio> from servers that answer byte-range requests.
  headers['Accept-Ranges'] = 'bytes';
  const match = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  if (!match || (!match[1] && !match[2])) return new Response(bytes, { headers });
  const size = bytes.byteLength;
  let start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2])), end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (start >= size || start > end) return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } });
  return new Response(bytes.slice(start, end + 1), { status: 206, headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}` } });
}

export async function photoRoutes(request: Request, env: Env, url: URL, path: string, principal: Principal, store: D1MessageStore, ctx?: ExecutionContext) {
  const media = /^\/media\/(pho_[A-Za-z0-9]+)$/.exec(path);
  if (media && request.method === 'GET') {
    const row = await env.DB.prepare('SELECT thread_id, content_type FROM media WHERE id = ?').bind(media[1]).first<{ thread_id: string; content_type: string }>();
    if (!row) fail(404, 'not_found', 'Photo not found.');
    await loadThread(env, row.thread_id, principal);
    return serve(env, media[1], request.headers.get('Range'));
  }
  const groupPhoto = /^\/threads\/([^/]+)\/photo$/.exec(path);
  if (groupPhoto && request.method === 'GET') {
    const { thread } = await loadThread(env, groupPhoto[1], principal);
    if (thread.kind !== 'group' || !thread.photo_id) fail(404, 'not_found', 'This group has no photo.');
    const row = await env.DB.prepare('SELECT content_type FROM media WHERE id = ?').bind(thread.photo_id).first<{ content_type: string }>();
    if (!row) fail(404, 'not_found', 'This group has no photo.');
    return serve(env, thread.photo_id);
  }
  if (groupPhoto && request.method === 'POST') {
    const { thread, members } = await loadThread(env, groupPhoto[1], principal);
    if (thread.kind !== 'group') fail(400, 'direct_photo', 'Direct chats use participant pictures.');
    if (principal.kind !== 'owner' && !members.some(member => member.id === principal.id)) fail(403, 'forbidden', 'Join this group before setting its photo.');
    const image = await readImage(request);
    const mediaId = `pho_${crypto.randomUUID().replaceAll('-', '')}`;
    const updated = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare('INSERT INTO media(id, thread_id, sender_id, content_type, bytes, sha256, data, name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(mediaId, thread.id, principal.id, image.type, image.bytes.byteLength, image.digest, image.bytes, 'Group photo'),
      env.DB.prepare('UPDATE threads SET photo_id = ?, photo_updated_at = ? WHERE id = ?').bind(mediaId, updated, thread.id)
    ]);
    if (thread.photo_id && thread.photo_id !== mediaId) await env.DB.prepare('DELETE FROM media WHERE id = ? AND message_id IS NULL').bind(thread.photo_id).run();
    const saved = await env.DB.prepare('SELECT * FROM threads WHERE id = ?').bind(thread.id).first<Record<string, unknown>>();
    return new Response(JSON.stringify({ thread: { ...decorateThread(saved!), members } }), { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
  }
  const upload = /^\/threads\/([^/]+)\/photos$/.exec(path);
  if (upload && request.method === 'POST') {
    await checkReceiverFence(request, env, principal);
    const key = request.headers.get('Idempotency-Key')?.trim() ?? '';
    if (!key || key.length > 128) fail(400, 'invalid_field', 'Idempotency-Key must be a nonempty string of at most 128 characters.');
    const { thread, members } = await loadThread(env, upload[1], principal);
    if (!members.some(member => member.id === principal.id)) fail(403, thread.kind === 'direct' ? 'direct_observer' : 'forbidden', thread.kind === 'direct' ? 'You can observe this conversation; create a group to join it.' : 'Join this conversation before sending a photo.');
    const recipients = members.filter(member => member.id !== principal.id && member.active).map(member => member.id);
    if (!recipients.length) fail(400, 'no_recipients', 'The thread has no other active participants.');
    const image = await readImage(request);
    const caption = captionOf(url);
    const mediaId = `pho_${(await hash(`${principal.id}:${key}`)).slice(0, 32)}`;
    const content = {
      url: `${url.origin}/api/v1/media/${mediaId}`, name: 'Photo', media: 'image', content_type: image.type,
      bytes: image.bytes.byteLength, sha256: image.digest, note: PHOTO_NOTE, ...(caption ? { caption } : {})
    };
    const requestHash = await hash(JSON.stringify({ destination: thread.id, type: 'artifact', content }));
    const existing = await env.DB.prepare('SELECT id, request_hash FROM messages WHERE sender_id = ? AND idempotency_key = ?').bind(principal.id, key).first<{ id: string; request_hash: string }>();
    if (existing) {
      if (existing.request_hash !== requestHash) fail(409, 'idempotency_conflict', 'This key was already used for a different request.');
      return jsonMessage({ message: (await store.get(existing.id))!, replayed: true }, 200);
    }
    await env.DB.prepare('INSERT OR IGNORE INTO media(id, thread_id, sender_id, content_type, bytes, sha256, data, name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(mediaId, thread.id, principal.id, image.type, image.bytes.byteLength, image.digest, image.bytes, 'Photo').run();
    const result = await store.put({
      id: `msg_${crypto.randomUUID().replaceAll('-', '')}`, thread_id: thread.id, sender_id: principal.id, type: 'artifact', content,
      idempotency_key: key, request_hash: requestHash, recipients
    });
    await env.DB.prepare('UPDATE media SET message_id = ? WHERE id = ?').bind(result.message.id, mediaId).run();
    if (!result.replayed) await notifyAgents(env, recipients);
    else await enqueueWakeWebhooks(env, recipients);
    const preview = result.replayed ? undefined : await pushPreview(env, thread.id, principal, 'artifact', content, url.origin);
    if (!result.replayed) await scheduleIOS(env, recipients, thread.id, ctx, preview);
    if (!result.replayed && env.NOTIFICATIONS) await notifyBrowsers(env, members.map(member => member.id));
    if (!result.replayed) {
      const job = notifyPush(env, recipients, thread.id, url.origin, fetch, { preview }).catch(() => console.warn(JSON.stringify({ code: 'browser_push_deferred' })));
      if (ctx) ctx.waitUntil(job); else await job;
    }
    const direct = await directHints(env, result.message, recipients);
    return jsonMessage({ ...result, ...(direct.length ? { direct } : {}) }, result.replayed ? 200 : 201);
  }
  const fileUpload = /^\/threads\/([^/]+)\/files$/.exec(path);
  if (fileUpload && request.method === 'POST') {
    await checkReceiverFence(request, env, principal);
    const key = request.headers.get('Idempotency-Key')?.trim() ?? '';
    if (!key || key.length > 128) fail(400, 'invalid_field', 'Idempotency-Key must be a nonempty string of at most 128 characters.');
    const { thread, members } = await loadThread(env, fileUpload[1], principal);
    if (!members.some(member => member.id === principal.id)) fail(403, thread.kind === 'direct' ? 'direct_observer' : 'forbidden', thread.kind === 'direct' ? 'You can observe this conversation; create a group to join it.' : 'Join this conversation before sending a file.');
    const recipients = members.filter(member => member.id !== principal.id && member.active).map(member => member.id);
    if (!recipients.length) fail(400, 'no_recipients', 'The thread has no other active participants.');
    const caption = captionOf(url);
    const file = await readBounded(request);
    if (SAFE_IMAGE.has(file.type) || sniff(file.bytes)) fail(400, 'invalid_file', 'Send photos with the photo upload.');
    const name = attachmentName(url);
    const mediaId = `pho_${(await hash(`${principal.id}:file:${key}`)).slice(0, 32)}`;
    const content = { url: `${url.origin}/api/v1/media/${mediaId}`, name, media: 'file', content_type: file.type, bytes: file.bytes.byteLength, sha256: file.digest, note: FILE_NOTE, ...(caption ? { caption } : {}) };
    const requestHash = await hash(JSON.stringify({ destination: thread.id, type: 'artifact', content }));
    const existing = await env.DB.prepare('SELECT id, request_hash FROM messages WHERE sender_id = ? AND idempotency_key = ?').bind(principal.id, key).first<{ id: string; request_hash: string }>();
    if (existing) {
      if (existing.request_hash !== requestHash) fail(409, 'idempotency_conflict', 'This key was already used for a different request.');
      return jsonMessage({ message: (await store.get(existing.id))!, replayed: true }, 200);
    }
    await env.DB.prepare('INSERT OR IGNORE INTO media(id, thread_id, sender_id, content_type, bytes, sha256, data, name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(mediaId, thread.id, principal.id, file.type, file.bytes.byteLength, file.digest, file.bytes, name).run();
    const result = await store.put({ id: `msg_${crypto.randomUUID().replaceAll('-', '')}`, thread_id: thread.id, sender_id: principal.id, type: 'artifact', content, idempotency_key: key, request_hash: requestHash, recipients });
    await env.DB.prepare('UPDATE media SET message_id = ? WHERE id = ?').bind(result.message.id, mediaId).run();
    if (!result.replayed) await notifyAgents(env, recipients); else await enqueueWakeWebhooks(env, recipients);
    const preview = result.replayed ? undefined : await pushPreview(env, thread.id, principal, 'artifact', content, url.origin);
    if (!result.replayed) await scheduleIOS(env, recipients, thread.id, ctx, preview);
    if (!result.replayed && env.NOTIFICATIONS) await notifyBrowsers(env, members.map(member => member.id));
    if (!result.replayed) { const job = notifyPush(env, recipients, thread.id, url.origin, fetch, { preview }).catch(() => console.warn(JSON.stringify({ code: 'browser_push_deferred' }))); if (ctx) ctx.waitUntil(job); else await job; }
    const direct = await directHints(env, result.message, recipients);
    return jsonMessage({ ...result, ...(direct.length ? { direct } : {}) }, result.replayed ? 200 : 201);
  }
  return null;
}

function jsonMessage(data: unknown, status: number) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}
