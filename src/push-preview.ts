import type { Env } from './types';
import { signedAvatarUrl } from './push-avatar';

// Lock-screen preview for APNs and browser push: sender (plus room name in groups) and the
// first part of the message as plain text. Markdown symbols are removed so "**PR #39**"
// reads as "PR #39".
export type PushPreview = {
  title: string; body: string;
  // For iOS communication notifications (sender picture on the alert).
  sender?: { id: string; name: string; avatar_url: string | null }; group_name?: string | null;
};

export const clip = (text: string, limit: number) => {
  const chars = [...text];
  return chars.length > limit ? chars.slice(0, limit - 1).join('').trimEnd() + '…' : text;
};

export const plainText = (text: string) => text
  .replace(/```[^\n]*\n?([\s\S]*?)```/g, '$1')
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/^[ \t]{0,3}(#{1,6}|>|[-*+]|\d+[.)])[ \t]+/gm, '')
  .replace(/\*\*|__|~~|`/g, '')
  .replace(/(^|[\s(])[*_]([^\s*_][^*_]*?)[*_](?=[\s).,!?]|$)/g, '$1$2')
  .replace(/\s+/g, ' ')
  .trim();

export function previewBody(type: string, content: unknown): string {
  if (type === 'text' && typeof content === 'string') return plainText(content);
  if (type === 'artifact' && content && typeof content === 'object') {
    const item = content as { media?: unknown; content_type?: unknown; name?: unknown; caption?: unknown };
    const kind = item.media === 'image' ? '사진'
      : typeof item.content_type === 'string' && item.content_type.startsWith('audio/') ? '음성 메시지'
      : '파일' + (typeof item.name === 'string' && item.name ? ': ' + item.name : '');
    const caption = typeof item.caption === 'string' ? plainText(item.caption) : '';
    return caption ? `${kind} · ${caption}` : kind;
  }
  return '';
}

export async function pushPreview(env: Env, threadId: string, sender: { id: string; name: string; avatar?: unknown }, type: string, content: unknown, origin?: string): Promise<PushPreview> {
  const senderName = sender.name;
  let room: string | null = null;
  if (!threadId.startsWith('thr_dm_')) {
    try { room = (await env.DB.prepare('SELECT title FROM threads WHERE id = ?').bind(threadId).first<{ title: string }>())?.title ?? null; } catch { room = null; }
  }
  return {
    title: clip(room ? `${senderName} · ${room}` : senderName, 60),
    body: clip(previewBody(type, content) || '새 메시지', 120),
    sender: { id: sender.id, name: clip(senderName, 60), avatar_url: origin ? await signedAvatarUrl(env, origin, sender.id, sender.avatar).catch(() => null) : null },
    group_name: room ? clip(room, 60) : null,
  };
}
