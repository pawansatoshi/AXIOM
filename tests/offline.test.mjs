// The installed app opens without a connection, in a real browser when one is there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import http from 'node:http';
import { uiFiles } from '../scripts/build.mjs';

const files = uiFiles();
test('every file the service worker keeps is served, under the address the page uses', () => {
  const list = JSON.parse(/FILES ?= ?(\[[^\]]+\])|=(\["\/"[^\]]+\])/.exec(files.sw)[0].replace(/^[^[]*/, ''));
  assert.deepEqual(list, ['/', '/app.js?v=' + files.hash, '/app.css?v=' + files.hash, '/know.js?v=' + files.hash, '/icon.svg', '/manifest.webmanifest']);
  assert.ok(files.app.length < 150000 && !/\beval\(|innerHTML|insertAdjacentHTML|document\.write/.test(files.app));
  assert.equal(JSON.parse(files.manifest).display, 'standalone');
});
let chromium; try { chromium = createRequire(import.meta.url)('playwright').chromium; } catch { /* not on GitHub */ }
test('a second start without a connection shows the chats of this phone', { skip: !chromium && 'no browser here' }, async () => {
  const { asset } = await gateway();
  let api = true;
  const server = http.createServer(async (q, a) => {
    const send = (s, h, b) => { a.writeHead(s, h); a.end(b); };
    if (q.url.startsWith('/api/')) {
      if (!api) return q.socket.destroy();
      const name = q.url.split('/').pop(), j = q.url === '/api/auth/state' ? { claimed: true, signed_in: true, csrf: 'x' } : q.url === '/api/owner/overview' ? { engine: {}, services: [], gateway_approvals: 0 } : { result: { chat_list: { chats: [] }, project_list: { projects: [] } }[name] || {} };
      return send(200, { 'content-type': 'application/json' }, JSON.stringify(j));
    }
    const r = asset(q.url.split('?')[0], new Request('http://localhost' + q.url));
    send(r ? r.status : 404, r ? Object.fromEntries(r.headers) : {}, r ? Buffer.from(await r.arrayBuffer()) : '');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const b = await chromium.launch();
  try {
    const page = await b.newPage(), url = 'http://localhost:' + server.address().port + '/';
    await page.goto(url); await page.getByText('What are you working on?').waitFor();
    await page.evaluate(() => { localStorage['ax:chats'] = JSON.stringify([{ id: 'chat_1', title: 'Kept here', updated: new Date().toISOString() }]); localStorage['ax:c:chat_1'] = JSON.stringify({ id: 'chat_1', title: 'Kept here', updated: new Date().toISOString(), messages: [{ id: 'a', role: 'user', text: 'Kept question', state: 'done' }] }); });
    await page.evaluate(async () => { await navigator.serviceWorker.ready; for (let i = 0; i < 50 && !navigator.serviceWorker.controller; i++) await new Promise((r) => setTimeout(r, 100)); });
    api = false; server.closeAllConnections(); await new Promise((r) => server.close(r));
    await page.goto(url + '#chat/chat_1'); await page.reload();
    await page.getByText('Kept question').waitFor({ timeout: 9000 });
  } finally { await b.close(); server.close(); }
});
async function gateway() {
  const { build } = await import('esbuild'), { uiPlugin } = await import('../scripts/build.mjs');
  const r = await build({ entryPoints: ['gateway/src/ui.ts'], bundle: true, write: false, format: 'esm', plugins: [uiPlugin()] });
  return import('data:text/javascript;base64,' + Buffer.from(r.outputFiles[0].text).toString('base64'));
}
