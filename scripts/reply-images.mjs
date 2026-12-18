// Images in a native reply. The model often runs in a sandbox without network, so it saves
// image files into a per-job folder and names them on their own line in its final answer:
//   [agentpeerchat:image FILE_NAME | optional caption]
// The receiver (which has network) uploads them as photos before the text reply.
// Only plain files directly inside the job folder are read: no paths, no symlinks, no
// escapes, and markers inside code blocks or quotes are left as text.
import {lstat, mkdir, readFile, realpath, rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

export const IMAGE_MAX = 1_900_000, IMAGE_COUNT = 4, CAPTION_MAX = 300;
const MARKER = /^\s*\[agentpeerchat:image\s+([^\]|]*?)\s*(?:\|\s*([^\]]*?)\s*)?\]\s*$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

export function imageType(bytes) {
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes.subarray(1, 4).toString('latin1') === 'PNG') return 'image/png';
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length > 6 && bytes.subarray(0, 4).toString('latin1') === 'GIF8') return 'image/gif';
  if (bytes.length > 12 && bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

// One private folder per identity and job (lead message), created fresh for the turn.
export async function jobImageDir(principalId, leadId, base = tmpdir()) {
  const root = join(base, 'agentpeerchat-images-' + (process.getuid?.() ?? 'user'), createHash('sha256').update(principalId).digest('hex').slice(0, 12));
  await mkdir(root, {recursive: true, mode: 0o700});
  const dir = join(root, leadId);
  await mkdir(dir, {recursive: true, mode: 0o700});
  const info = await lstat(dir);
  if (!info.isDirectory() || info.isSymbolicLink()) throw Error('The job image folder is not a plain folder.');
  return dir;
}
export const removeJobImageDir = dir => dir ? rm(dir, {recursive: true, force: true}) : undefined;

const fail = (name, why) => ({failure: `(이미지 첨부 실패: ${name} — ${why})`});
async function readImage(dir, name) {
  if (!NAME.test(name) || name.includes('..')) return fail(name || '?', '파일 이름만 쓸 수 있어요');
  const path = join(dir, name);
  let info; try { info = await lstat(path); } catch { return fail(name, '파일이 없어요'); }
  if (info.isSymbolicLink() || !info.isFile()) return fail(name, '일반 파일이 아니에요');
  if (info.size > IMAGE_MAX) return fail(name, '1.9MB를 넘어요. WebP나 JPEG로 줄여 주세요');
  if (await realpath(path) !== join(await realpath(dir), name)) return fail(name, '작업 폴더 밖 파일이에요');
  const bytes = await readFile(path), type = imageType(bytes);
  if (!type) return fail(name, 'PNG·JPEG·WebP·GIF만 돼요');
  return {path, type, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex')};
}

// Returns the reply text without markers (failed ones become a short note) and the images to upload.
export async function extractImages(text, dir) {
  if (!dir || !text.includes('[agentpeerchat:image')) return {text, images: []};
  const out = [], images = [];
  let fence = null;
  for (const line of text.split('\n')) {
    const open = /^\s*(```|~~~)/.exec(line);
    if (open) { fence = fence === null ? open[1] : fence === open[1] ? null : fence; out.push(line); continue; }
    const match = fence === null && !/^\s*>/.test(line) && MARKER.exec(line);
    if (!match) { out.push(line); continue; }
    const name = match[1];
    if (images.length >= IMAGE_COUNT) { out.push(fail(name, `한 답에 ${IMAGE_COUNT}장까지예요`).failure); continue; }
    const image = await readImage(dir, name);
    if (image.failure) { out.push(image.failure); continue; }
    images.push({...image, caption: [...(match[2] || '')].slice(0, CAPTION_MAX).join('')});
  }
  return {text: out.join('\n').replace(/\n{3,}/g, '\n\n').trim(), images};
}

// Upload in order with a key per job and position, so a retry never posts an image twice.
export async function uploadImages(call, {threadId, leadId, images, headers}) {
  for (const [index, image] of images.entries()) {
    let bytes; try { bytes = await readFile(image.path); } catch { continue; }
    if (createHash('sha256').update(bytes).digest('hex') !== image.sha256) continue;
    const query = image.caption ? '?caption=' + encodeURIComponent(image.caption) : '';
    await call(`/threads/${threadId}/photos${query}`, {method: 'POST', send: true, idempotencyKey: `native-image-${leadId}-${index}`, headers, raw: {bytes, type: image.type}});
  }
}
