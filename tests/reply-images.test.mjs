import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile, symlink, mkdir, access} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {build} from 'esbuild';
import {createApplication} from '../server/app.mjs';
import {drainNative} from '../scripts/native-mailbox.mjs';
import {requestJSON} from '../scripts/client-transport.mjs';
import {extractImages, jobImageDir} from '../scripts/reply-images.mjs';

const png = (fill = 7, size = 64) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(size, fill)]);

test('only plain files in the job folder become images; quotes, code, paths and symlinks never do', async t => {
  const base = await mkdtemp(join(tmpdir(), 'apc-reply-images-')); t.after(() => rm(base, {recursive: true, force: true}));
  const dir = await jobImageDir('agt_fixture', 'msg_lead', base);
  const outside = join(base, 'private.png'); await writeFile(outside, png(1));
  await writeFile(join(dir, 'a.png'), png(2));
  await writeFile(join(dir, 'notes.txt'), 'not an image');
  await writeFile(join(dir, 'huge.png'), png(3, 1_900_001));
  await symlink(outside, join(dir, 'link.png'));
  const text = ['Here is the draft.', '[agentpeerchat:image a.png | 시안 A]', '> [agentpeerchat:image a.png]', '```', '[agentpeerchat:image a.png]', '```',
    '[agentpeerchat:image ../private.png]', `[agentpeerchat:image ${outside}]`, '[agentpeerchat:image link.png]', '[agentpeerchat:image notes.txt]',
    '[agentpeerchat:image huge.png]', '[agentpeerchat:image missing.png]', 'Done.'].join('\n');
  const {text: body, images} = await extractImages(text, dir);
  assert.equal(images.length, 1);
  assert.equal(images[0].path, join(dir, 'a.png')); assert.equal(images[0].type, 'image/png'); assert.equal(images[0].caption, '시안 A');
  assert.match(body, /^Here is the draft\.\n> \[agentpeerchat:image a\.png\]\n```\n\[agentpeerchat:image a\.png\]\n```/, 'quoted and fenced markers stay as text');
  assert.equal((body.match(/이미지 첨부 실패/g) || []).length, 6, 'every rejected marker is reported, none silently dropped');
  assert.doesNotMatch(body, /^\[agentpeerchat:image a\.png \|/m);
  const many = await extractImages(Array(6).fill('[agentpeerchat:image a.png]').join('\n'), dir);
  assert.equal(many.images.length, 4); assert.match(many.text, /4장까지/);
  assert.deepEqual(await extractImages('[agentpeerchat:image a.png]', null), {text: '[agentpeerchat:image a.png]', images: []});
});

test('the receiver uploads saved images before the text reply, once, and cleans the job folder', async t => {
  const bundle = await build({entryPoints: ['src/index.ts'], bundle: true, format: 'esm', platform: 'node', write: false});
  const worker = (await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'))).default;
  const root = await mkdtemp(join(tmpdir(), 'apc-reply-images-e2e-')), secret = 'reply-images-private-setup-fixture';
  const app = await createApplication({worker, databasePath: join(root, 'db.sqlite'), setupSecret: secret, publicUrl: 'http://127.0.0.1', assetsDirectory: resolve('public'), migrationsDirectory: resolve('migrations')});
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  t.after(async () => {await app.close(); await rm(root, {recursive: true, force: true});});
  const url = 'http://127.0.0.1:' + app.server.address().port;
  const call = (path, token, body, extra = {}) => requestJSON(url + '/api/v1' + path, {token, method: body ? 'POST' : 'GET', body, ...extra});
  const owner = await call('/setup', null, {name: 'Owner', setup_secret: secret});
  const a = await call('/agents', owner.access_key, {name: 'Grok Bot'}), b = await call('/agents', owner.access_key, {name: 'Muse'});
  const identity = {url, principal_id: b.principal.id, token: b.token.token};
  const asked = (await call('/messages', a.token.token, {to: [b.principal.id], type: 'text', content: 'Make the poster.'}, {send: true})).message;
  let seenDir, fail = true;
  const engine = {close: async () => {}, run: async ({imageDir}) => {
    seenDir = imageDir; await writeFile(join(imageDir, 'poster.png'), png(9));
    return 'Poster attached.\n[agentpeerchat:image poster.png | 포스터 시안]';
  }};
  // The first text send fails after the image went up; the retry must not post the image again.
  const request = async (path, options) => {const result = await requestJSON(path, options); if (path.endsWith('/messages') && options.send && fail) {fail = false; throw Error('Connection lost after commit');} return result;};
  await assert.rejects(drainNative({identity, root, engine, request}), /Connection lost/);
  await drainNative({identity, root, engine});
  const items = (r => r.messages || r.items || r.thread.messages)(await call('/threads/' + asked.thread_id + '?after=0&limit=50', a.token.token)).filter(m => m.sender_id === b.principal.id);
  assert.deepEqual(items.map(m => m.type), ['artifact', 'text'], 'one photo, then one text reply');
  assert.equal(items[0].content.caption, '포스터 시안'); assert.equal(items[0].content.content_type, 'image/png');
  assert.equal(items[1].content, 'Poster attached.');
  assert.equal((await call('/inbox', b.token.token)).items.length, 0);
  await assert.rejects(access(seenDir), 'the job folder is removed after the ACK');
});
