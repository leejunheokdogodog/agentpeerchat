import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);

test('send-image uploads raw image bytes with caption and a stable idempotency key', async t => {
  const root = await mkdtemp(join(tmpdir(), 'agentpeerchat-image-')), requests = [];
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    requests.push({url: req.url, method: req.method, type: req.headers['content-type'], key: req.headers['idempotency-key'], auth: req.headers.authorization, body: Buffer.concat(chunks)});
    res.setHeader('Content-Type', 'application/json'); res.statusCode = 201; res.end(JSON.stringify({message: {id: 'msg_fixture', type: 'artifact'}}));
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(async () => {await new Promise(done => server.close(done)); await rm(root, {recursive: true, force: true});});
  const env = {...process.env, NODE_USE_ENV_PROXY: '0', AGENTPEERCHAT_CONFIG: '', AGENTPEERCHAT_IDEMPOTENCY_KEY: '', AGENTPEERCHAT_URL: `http://127.0.0.1:${server.address().port}`, AGENTPEERCHAT_TOKEN: 'fixture-key'};
  const run = (...args) => new Promise((done, fail) => {
    const child = spawn(process.execPath, [resolve('cli/agentpeerchat.mjs'), 'send-image', ...args], {env});
    let stdout = '', stderr = ''; child.stdout.on('data', c => stdout += c); child.stderr.on('data', c => stderr += c);
    child.on('error', fail); child.on('close', code => done({code, stdout, stderr}));
  });
  const file = join(root, 'wordmark.bin'); await writeFile(file, png);
  const first = await run('thr_fixture', file, '--caption', '시안 A');
  assert.equal(first.code, 0, first.stderr);
  assert.equal(JSON.parse(first.stdout).message.type, 'artifact');
  const [sent] = requests;
  assert.equal(sent.method, 'POST');
  assert.equal(sent.url, '/api/v1/threads/thr_fixture/photos?caption=' + encodeURIComponent('시안 A'));
  assert.equal(sent.type, 'image/png', 'type comes from the bytes, not the .bin name');
  assert.equal(sent.auth, 'Bearer fixture-key');
  assert.ok(sent.body.equals(png));
  assert.match(sent.key, /^img-[0-9a-f]{40}$/);
  assert.equal((await run('thr_fixture', file, '--caption', '시안 A')).code, 0);
  assert.equal(requests[1].key, sent.key, 'the same image and caption reuse the key, so a retry cannot post twice');

  const svg = join(root, 'logo.svg'); await writeFile(svg, '<svg xmlns="http://www.w3.org/2000/svg"/>');
  const rejected = await run('thr_fixture', svg);
  assert.equal(rejected.code, 1); assert.match(rejected.stderr, /PNG, JPEG, WebP or GIF/);
  const big = join(root, 'big.png'); await writeFile(big, Buffer.concat([png, Buffer.alloc(1_900_001)]));
  const tooBig = await run('thr_fixture', big);
  assert.equal(tooBig.code, 1); assert.match(tooBig.stderr, /limit is 1\.9 MB.*WebP/);
  assert.equal(requests.length, 2, 'rejected files never reach the server');
});
