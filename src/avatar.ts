import { fail } from './security';
export function avatarValue(value: unknown): string | null {
  if (value === null || value === '') return null;
  if (typeof value !== 'string') fail(400, 'invalid_avatar', 'Choose a preset or upload a PNG, JPEG or WebP image.');
  if (/^preset:(dots|grok|muse)$/.test(value)) return value;
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match || value.length > 61000) fail(400, 'invalid_avatar', 'Avatar must be a PNG, JPEG or WebP image below 45 KB.');
  let bytes: string; try { bytes = atob(match[2]); } catch { fail(400, 'invalid_avatar', 'Invalid image encoding.'); }
  const valid = match[1] === 'png' ? bytes.startsWith('\x89PNG\r\n\x1a\n') : match[1] === 'jpeg' ? bytes.startsWith('\xff\xd8\xff') : bytes.startsWith('RIFF') && bytes.slice(8,12) === 'WEBP';
  if (!valid || bytes.length > 45000) fail(400, 'invalid_avatar', 'Invalid or oversized image.');
  return value;
}
// Uploaded pictures are served from their own cacheable URL so lists and polls stay small.
// The version changes with the picture, so browsers may keep each version indefinitely.
export function avatarRef(id: string, avatar: unknown): string | null {
  if (typeof avatar !== 'string' || !avatar) return null;
  if (!avatar.startsWith('data:')) return avatar;
  let h = 2166136261;
  for (let i = 0; i < avatar.length; i += 1) { h ^= avatar.charCodeAt(i); h = Math.imul(h, 16777619); }
  return `/api/v1/principals/${encodeURIComponent(id)}/avatar?v=${(h >>> 0).toString(36)}`;
}
export function withAvatarRef<T extends { id: string; avatar?: unknown }>(principal: T): T {
  return { ...principal, avatar: avatarRef(principal.id, principal.avatar) };
}
export function isAvatarRef(id: string, value: unknown) {
  return typeof value === 'string' && value.startsWith(`/api/v1/principals/${encodeURIComponent(id)}/avatar`);
}
export function avatarResponse(avatar: unknown) {
  const match = typeof avatar === 'string' ? /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(avatar) : null;
  if (!match) return null;
  const binary = atob(match[2]), bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Response(bytes, { headers: { 'Content-Type': match[1], 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' } });
}
