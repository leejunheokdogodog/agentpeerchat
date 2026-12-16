import { createServer } from 'node:http';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { chromium } from 'playwright';

const root = new URL('../public/', import.meta.url).pathname;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.md': 'text/plain', '.json': 'application/json' };
const bundled = await build({ entryPoints: ['src/index.ts'], bundle: true, format: 'esm', platform: 'browser', write: false });
const mf = new Miniflare(convertV4MiniflareOptions({ workers: [{ name: 'agentpeerchat', modules: true, script: bundled.outputFiles[0].text, compatibilityDate: '2026-10-02',
  d1Databases: { DB: 'photo-browser' }, bindings: { SETUP_SECRET: 'photo-browser-setup-secret-32chars' },
  serviceBindings: { ASSETS: async () => new Response('static', { status: 404 }) } }] }));
const db = await mf.getD1Database('DB');
for (const file of (await readdir('migrations')).filter(name => name.endsWith('.sql')).sort()) await db.exec((await readFile(`migrations/${file}`, 'utf8')).replaceAll('\n', ' '));

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const chunks = []; for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  if (url.pathname.startsWith('/api/')) {
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
    const target = `http://127.0.0.1:${server.address().port}${req.url}`;
    const response = await mf.dispatchFetch(target, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) || !body.length ? undefined : body });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
    return;
  }
  const path = normalize(decodeURIComponent(url.pathname));
  const file = join(root, path === '/' ? 'index.html' : path);
  try {
    const bytes = await readFile(file);
    res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(bytes);
  } catch { res.writeHead(404); res.end('missing'); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
async function api(path, options = {}) {
  const response = await mf.dispatchFetch(`${origin}/api/v1${path}`, { method: options.method || 'GET', headers: { ...(options.key ? { Authorization: `Bearer ${options.key}` } : {}), ...(options.body ? { 'Content-Type': 'application/json' } : {}) }, body: options.body ? JSON.stringify(options.body) : undefined });
  const data = await response.json();
  if (!response.ok) throw new Error(`${response.status} ${JSON.stringify(data)}`);
  return data;
}
const owner = await api('/setup', { method: 'POST', body: { name: 'Owner', setup_secret: 'photo-browser-setup-secret-32chars' } });
const agent = await api('/agents', { method: 'POST', key: owner.access_key, body: { name: 'Camera' } });
await api('/threads', { method: 'POST', key: owner.access_key, body: { kind: 'direct', members: [agent.principal.id] } });
await api('/threads', { method: 'POST', key: owner.access_key, body: { title: 'Snapshots', members: [agent.principal.id] } });
const pngPath = '/tmp/agentpeerchat-photo.png';
const { deflateSync } = await import('node:zlib');
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = buffer => { let c = 0xffffffff; for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (tag, data) => { const type = Buffer.from(tag), body = Buffer.concat([type, data]), length = Buffer.alloc(4), sum = Buffer.alloc(4); length.writeUInt32BE(data.length); sum.writeUInt32BE(crc32(body)); return Buffer.concat([length, body, sum]); };
const width = 8, height = 8, header = Buffer.alloc(13);
header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
const raw = Buffer.concat(Array.from({ length: height }, () => Buffer.concat([Buffer.from([0]), Buffer.from({ length: width * 3 }, (_, index) => [40, 120, 200][index % 3])])));
await writeFile(pngPath, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ serviceWorkers: 'block' });
const failures = [];
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); if (!ok) failures.push(name); };
await page.goto(`${origin}/#access_key=${owner.access_key}`, { waitUntil: 'networkidle' });
await page.waitForSelector('#thread-list .thread-item');
await page.getByRole('button', { name: 'Direct chat: Camera Direct' }).click();
await page.waitForSelector('#message-text:not([disabled])');
await page.locator('#message-text').fill('from the camera roll');
await page.locator('#file-input').setInputFiles(pngPath);
await page.waitForSelector('#attachment-tray:not([hidden]) .attachment-thumb');
await page.locator('#send-button').click();
await Promise.race([
  page.waitForSelector('.message-photo img'),
  page.waitForFunction(() => document.querySelector('#compose-error')?.textContent)
]);
const errorText = await page.locator('#compose-error').textContent();
if (errorText) throw new Error(errorText);
const sent = await page.locator('.message-photo img').evaluate(image => ({ src: image.src, width: image.naturalWidth, caption: image.alt, field: document.querySelector('#message-text').value }));
check('photo appears inline', sent.src.includes('/api/v1/media/pho_') && sent.width > 0 && sent.caption === 'from the camera roll', JSON.stringify(sent));
check('caption clears the composer', sent.field === '');
await page.locator('.message-photo').click();
await page.waitForSelector('#photo-viewer[open]');
const full = await page.locator('#photo-viewer-image').evaluate(image => ({ open: image.closest('dialog').open, src: image.currentSrc, width: image.naturalWidth }));
check('photo opens full size', full.open && full.src.includes('/api/v1/media/') && full.width > 0, JSON.stringify(full));
await page.locator('#photo-viewer-close').click();
await page.getByRole('button', { name: /Group chat: Camera, Owner/ }).click();
await page.locator('#group-info').click();
await page.getByRole('button', { name: '단톡방 사진 바꾸기' }).waitFor();
await page.locator('#group-photo-input').setInputFiles(pngPath);
await page.waitForSelector('#chat-avatar .group-photo');
await page.waitForSelector('#thread-list .group-photo');
const group = await page.locator('#chat-avatar .group-photo').evaluate(image => ({ src: image.src, width: image.naturalWidth, list: !!document.querySelector('#thread-list .group-photo') }));
check('group photo shows in the header and chat list', group.src.includes('/api/v1/threads/') && group.src.includes('/photo') && group.width > 0 && group.list, JSON.stringify(group));
await browser.close();
server.close();
await mf.dispose();
if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log('photo browser check passed');
