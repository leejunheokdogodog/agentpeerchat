import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1AAAAABJRU5ErkJggg==', 'base64');
const setup = 'photo-test-setup-secret-with-32-bytes';
const origin = 'https://agentpeerchat.test';
let mf, ownerKey, agentKey, outsiderKey, directId, groupId;

async function call(path, { method = 'GET', key = ownerKey, body, idempotency, type = 'application/json', headers: extra = {} } = {}) {
  const binary = body && !type.includes('json');
  const response = await mf.dispatchFetch(`${origin}/api/v1${path}`, {
    method,
    headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(body === undefined ? {} : { 'Content-Type': type }), ...(idempotency ? { 'Idempotency-Key': idempotency } : {}), ...extra },
    body: body === undefined ? undefined : binary ? body : JSON.stringify(body)
  });
  const bytes = new Uint8Array(await response.arrayBuffer());
  const text = new TextDecoder().decode(bytes);
  let data = text;
  if ((response.headers.get('content-type') || '').includes('json')) data = text ? JSON.parse(text) : null;
  return { status: response.status, data, bytes, headers: response.headers };
}

before(async () => {
  const bundled = await build({ entryPoints: ['src/index.ts'], bundle: true, format: 'esm', platform: 'browser', write: false });
  if (process.env.AGENTPEERCHAT_TEST_BACKEND === 'sqlite') {
    const { SQLiteDatabase } = await import('../server/sqlite.mjs');
    const worker = (await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'))).default;
    const db = new SQLiteDatabase(':memory:');
    mf = { dispatchFetch: (url, options) => worker.fetch(new Request(url, options), { DB: db, SETUP_SECRET: setup, ASSETS: { fetch: async () => new Response('static assets') } }), dispose: async () => db.close() };
    for (const file of (await readdir('migrations')).filter(name => name.endsWith('.sql')).sort()) await db.exec((await readFile(`migrations/${file}`, 'utf8')).replaceAll('\n', ' '));
  } else {
    mf = new Miniflare(convertV4MiniflareOptions({ workers: [{ name: 'agentpeerchat', modules: true, script: bundled.outputFiles[0].text, compatibilityDate: '2026-10-02',
      d1Databases: { DB: 'photo-database' }, bindings: { SETUP_SECRET: setup },
      serviceBindings: { ASSETS: async () => new Response('static assets') } }] }));
    const db = await mf.getD1Database('DB');
    for (const file of (await readdir('migrations')).filter(name => name.endsWith('.sql')).sort()) await db.exec((await readFile(`migrations/${file}`, 'utf8')).replaceAll('\n', ' '));
  }
  const owner = await call('/setup', { method: 'POST', key: null, body: { name: 'Owner', setup_secret: setup } });
  ownerKey = owner.data.access_key;
  const agent = await call('/agents', { method: 'POST', body: { name: 'Camera' } });
  agentKey = agent.data.token.token;
  const outsider = await call('/agents', { method: 'POST', body: { name: 'Outsider' } });
  outsiderKey = outsider.data.token.token;
  directId = (await call('/threads', { method: 'POST', body: { kind: 'direct', members: [agent.data.principal.id] } })).data.thread.id;
  groupId = (await call('/threads', { method: 'POST', body: { title: 'Snapshots', members: [agent.data.principal.id] } })).data.thread.id;
});
after(async () => { await mf?.dispose(); });

test('a member can send a photo, other members can fetch it, and text sends stay unchanged', async () => {
  const text = await call('/messages', { method: 'POST', key: agentKey, idempotency: 'still-text', body: { thread_id: directId, type: 'text', content: 'hello' } });
  assert.equal(text.status, 201);
  assert.equal(text.data.message.type, 'text');
  assert.equal(text.data.message.content, 'hello');
  const sent = await call(`/threads/${directId}/photos?caption=${encodeURIComponent('look')}`, { method: 'POST', idempotency: 'photo-1', type: 'image/png', body: png });
  assert.equal(sent.status, 201);
  assert.equal(sent.data.message.type, 'artifact');
  assert.equal(sent.data.message.content.media, 'image');
  assert.equal(sent.data.message.content.name, 'Photo');
  assert.equal(sent.data.message.content.caption, 'look');
  assert.match(sent.data.message.content.note, /photo was sent/i);
  assert.match(sent.data.message.content.url, /^https:\/\/agentpeerchat\.test\/api\/v1\/media\/pho_/);
  const inbox = await call('/inbox', { key: agentKey });
  const photo = inbox.data.items.find(item => item.id === sent.data.message.id);
  assert.equal(photo.content.note, sent.data.message.content.note);
  assert.equal(photo.content.url, sent.data.message.content.url);
  const media = await call(new URL(sent.data.message.content.url).pathname.replace('/api/v1', ''), { key: agentKey });
  assert.equal(media.status, 200);
  assert.equal(media.headers.get('content-type'), 'image/png');
  assert.deepEqual(media.bytes, new Uint8Array(png));
  assert.equal((await call(new URL(sent.data.message.content.url).pathname.replace('/api/v1', ''), { key: outsiderKey })).status, 404);
  assert.equal((await call(`/threads/${directId}/photos?caption=${encodeURIComponent('look')}`, { method: 'POST', idempotency: 'photo-1', type: 'image/png', body: png })).status, 200);
  const changed = Buffer.from(png); changed[changed.length - 1] ^= 0xff;
  assert.equal((await call(`/threads/${directId}/photos?caption=${encodeURIComponent('look')}`, { method: 'POST', idempotency: 'photo-1', type: 'image/png', body: changed })).status, 409);
  assert.equal((await call(`/threads/${directId}/photos`, { method: 'POST', idempotency: 'bad-type', type: 'image/svg+xml', body: png })).status, 415);
  assert.equal((await call(`/threads/${directId}/photos`, { method: 'POST', idempotency: 'bad-bytes', type: 'image/png', body: Buffer.from('not-a-photo') })).status, 400);
  assert.equal((await call(`/threads/${directId}/photo`, { method: 'POST', type: 'image/png', body: png })).status, 400);
  const notes = Buffer.from('hello file');
  const file = await call(`/threads/${directId}/files?name=notes.txt&caption=${encodeURIComponent('설명 & +')}`, { method: 'POST', idempotency: 'file-1', type: 'text/plain', body: notes });
  assert.equal(file.status, 201);
  assert.equal(file.data.message.type, 'artifact');
  assert.equal(file.data.message.content.media, 'file');
  assert.equal(file.data.message.content.name, 'notes.txt');
  assert.equal(file.data.message.content.caption, '설명 & +');
  assert.match(file.data.message.content.note, /file was sent/i);
  const downloaded = await call(new URL(file.data.message.content.url).pathname.replace('/api/v1', ''), { key: agentKey });
  assert.equal(downloaded.status, 200);
  assert.match(downloaded.headers.get('content-disposition'), /notes\.txt/);
  assert.equal(new TextDecoder().decode(downloaded.bytes), 'hello file');
  assert.equal((await call(`/threads/${directId}/files?name=picture.png`, { method: 'POST', idempotency: 'file-photo', type: 'image/png', body: png })).status, 400);
  assert.equal(downloaded.headers.get('content-disposition').startsWith('attachment;'), true, 'ordinary files still download');
});

test('voice messages from the iOS app play inline and answer byte-range requests', async () => {
  const voice = mp4(['soun'], 1000);
  const sent = await call(`/threads/${directId}/files?name=voice.m4a`, { method: 'POST', idempotency: 'voice-1', type: 'audio/mp4', body: voice });
  assert.equal(sent.status, 201); assert.equal(sent.data.message.content.content_type, 'audio/mp4');
  const path = new URL(sent.data.message.content.url).pathname.replace('/api/v1', '');
  const full = await call(path, { key: agentKey });
  assert.equal(full.status, 200); assert.equal(full.headers.get('content-type'), 'audio/mp4');
  assert.match(full.headers.get('content-disposition'), /^inline; filename="voice\.m4a"/);
  assert.equal(full.headers.get('accept-ranges'), 'bytes'); assert.equal(full.bytes.byteLength, 1000);
  const probe = await call(path, { headers: { Range: 'bytes=0-1' } });
  assert.equal(probe.status, 206); assert.equal(probe.headers.get('content-range'), 'bytes 0-1/1000'); assert.deepEqual([...probe.bytes], [...voice.subarray(0, 2)]);
  const tail = await call(path, { headers: { Range: 'bytes=990-' } });
  assert.equal(tail.status, 206); assert.equal(tail.headers.get('content-range'), 'bytes 990-999/1000'); assert.equal(tail.bytes.byteLength, 10);
  const suffix = await call(path, { headers: { Range: 'bytes=-4' } });
  assert.equal(suffix.headers.get('content-range'), 'bytes 996-999/1000');
  assert.equal((await call(path, { headers: { Range: 'bytes=5000-' } })).status, 416);
  const fake = await call(`/threads/${directId}/files?name=voice.m4a`, { method: 'POST', idempotency: 'voice-fake', type: 'audio/mp4', body: Buffer.from('<html><script>alert(1)</script></html>') });
  assert.equal(fake.status, 201); assert.equal(fake.data.message.content.content_type, 'application/octet-stream', 'bytes that are not M4A are not labelled audio');
  const fakeFile = await call(new URL(fake.data.message.content.url).pathname.replace('/api/v1', ''), { key: agentKey });
  assert.match(fakeFile.headers.get('content-disposition'), /^attachment;/);
  const typeOf = async (name, type, body, key) => (await call(`/threads/${directId}/files?name=${name}`, { method: 'POST', idempotency: key, type, body })).data.message.content.content_type;
  assert.equal(await typeOf('clip.m4a', 'audio/mp4', mp4(['vide', 'soun'], 400), 'voice-video'), 'application/octet-stream', 'an MP4 with a video track is not a voice message');
  assert.equal(await typeOf('silent.m4a', 'audio/mp4', mp4([], 400), 'voice-empty'), 'application/octet-stream', 'an MP4 without a sound track is not a voice message');
  const adts = Buffer.alloc(200); adts.set([0xff, 0xf1, 0x50, 0x80, 0x1f, 0xfc, 0x00]);
  assert.equal(await typeOf('song.mp3', 'audio/mpeg', adts, 'voice-aac-as-mp3'), 'application/octet-stream', 'ADTS AAC declared as MP3 is rejected');
  assert.equal(await typeOf('voice.aac', 'audio/aac', adts, 'voice-aac'), 'audio/aac');
  const mp3 = Buffer.alloc(200); mp3.set([0xff, 0xfb, 0x90, 0x64]);
  assert.equal(await typeOf('song.mp3', 'audio/mpeg', mp3, 'voice-mp3'), 'audio/mpeg');
  const tagged = Buffer.alloc(300); tagged.set([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 20]); tagged.set([0xff, 0xfb, 0x90, 0x64], 30);
  assert.equal(await typeOf('tagged.mp3', 'audio/mpeg', tagged, 'voice-id3'), 'audio/mpeg');
});

// Minimal ISO-BMFF file: ftyp, then moov > trak > mdia > hdlr for each handler type, padded to length.
function mp4(handlers, length) {
  const box = (type, ...parts) => { const body = Buffer.concat(parts); const head = Buffer.alloc(8); head.writeUInt32BE(8 + body.length); head.write(type, 4, 'latin1'); return Buffer.concat([head, body]); };
  const hdlr = type => box('hdlr', Buffer.alloc(8), Buffer.from(type, 'latin1'), Buffer.alloc(13));
  const file = Buffer.concat([box('ftyp', Buffer.from('M4A \0\0\0\0M4A isom', 'latin1')), box('moov', ...handlers.map(type => box('trak', box('mdia', hdlr(type)))))]);
  return Buffer.concat([file, box('free', Buffer.alloc(Math.max(0, length - file.length - 8)))]);
}

test('group members and the owner can set a group photo shown on the thread', async () => {
  const set = await call(`/threads/${groupId}/photo`, { method: 'POST', key: agentKey, type: 'image/png', body: png });
  assert.equal(set.status, 200);
  assert.match(set.data.thread.photo_url, new RegExp(`^/api/v1/threads/${groupId}/photo\\?v=`));
  assert.equal(set.data.thread.photo_id, undefined);
  const listed = await call('/threads');
  const group = listed.data.items.find(item => item.id === groupId);
  assert.equal(group.photo_url, set.data.thread.photo_url);
  const image = await call(set.data.thread.photo_url.replace('/api/v1', ''), { key: ownerKey });
  assert.equal(image.status, 200);
  assert.deepEqual(image.bytes, new Uint8Array(png));
  assert.equal((await call(set.data.thread.photo_url.replace('/api/v1', ''), { key: outsiderKey })).status, 404);
  const replaced = await call(`/threads/${groupId}/photo`, { method: 'POST', type: 'image/png', body: png });
  assert.equal(replaced.status, 200);
  assert.notEqual(replaced.data.thread.photo_url, set.data.thread.photo_url);
});
