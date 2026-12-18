import type { Env } from './types';
import { avatarRef, avatarResponse } from './avatar';

// A Notification Service Extension has no session cookie, so APNs carries a short-lived
// signed link to the sender's picture. The signature covers the principal, the picture
// version and the expiry; nothing else is reachable through it.
const TTL_SECONDS = 7 * 24 * 3600;
const encoder = new TextEncoder();
const b64url = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

async function signature(env: Env, id: string, version: string, exp: number) {
  const key = await crypto.subtle.importKey('raw', encoder.encode('push-avatar:' + env.SETUP_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, encoder.encode(`${id}\n${version}\n${exp}`))).slice(0, 43);
}

export async function signedAvatarUrl(env: Env, origin: string, id: string, avatar: unknown, now = Date.now()): Promise<string | null> {
  if (!env.SETUP_SECRET) return null;
  const ref = avatarRef(id, avatar);
  const version = ref && /^\/api\/v1\/principals\/[^/]+\/avatar\?v=([a-z0-9]+)$/.exec(ref)?.[1];
  if (!version) return null;
  const exp = Math.floor(now / 1000) + TTL_SECONDS;
  return `${origin}/api/v1/push-avatar/${encodeURIComponent(id)}?v=${version}&exp=${exp}&sig=${await signature(env, id, version, exp)}`;
}

export async function pushAvatarRoute(request: Request, env: Env, path: string): Promise<Response | null> {
  const match = /^\/push-avatar\/([A-Za-z0-9_]+)$/.exec(path);
  if (!match || request.method !== 'GET') return null;
  const params = new URL(request.url).searchParams, version = params.get('v') ?? '', sig = params.get('sig') ?? '', exp = Number(params.get('exp'));
  const denied = () => Response.json({ error: { code: 'not_found', message: 'Not found.' } }, { status: 404 });
  if (!env.SETUP_SECRET || !/^[a-z0-9]{1,16}$/.test(version) || !Number.isInteger(exp) || exp * 1000 < Date.now()) return denied();
  const expected = await signature(env, match[1], version, exp);
  if (sig.length !== expected.length) return denied();
  let diff = 0;
  for (let i = 0; i < sig.length; i += 1) diff |= sig.charCodeAt(i) ^ expected.charCodeAt(i);
  if (diff) return denied();
  const row = await env.DB.prepare('SELECT avatar FROM principals WHERE id = ?').bind(match[1]).first<{ avatar: string | null }>();
  // A changed picture gets a new version; old links stop working.
  if (!row || avatarRef(match[1], row.avatar) !== `/api/v1/principals/${match[1]}/avatar?v=${version}`) return denied();
  return avatarResponse(row.avatar) ?? denied();
}
