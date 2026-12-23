// The deploy script against a stand-in for Cloudflare's API and the two Workers.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';

const NEW = 'a'.repeat(40);
async function run({ broken, env = {} } = {}) {
  const live = { 'uaiw-staging': 'old', uaiw: 'old' }, log = [], uploads = [];
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString(), send = (status, j) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
    const site = /^\/site\/([\w-]+)\/(\w+)/.exec(req.url), api = /^\/api\/accounts\/acc\/workers\/scripts\/([\w-]+)\/?(\w*)/.exec(req.url);
    if (site) return site[2] === 'mcp' ? send(401, {}) : send(200, { ok: true, build: live[site[1]] === 'new' && site[1] !== broken ? NEW : 'old' });
    if (req.headers.authorization !== 'Bearer token') return send(403, { success: false, errors: [{ message: 'no permission' }] });
    log.push(`${req.method} ${api[1]} ${api[2]}`.trim());
    if (api[2] === 'settings') return send(200, { success: true, result: { bindings: [{ type: 'd1', name: 'DB', id: '1' }, { type: 'secret_text', name: 'MASTER_KEY' }, { type: 'plain_text', name: 'BUILD', text: 'old' }] } });
    if (api[2] === 'deployments' && req.method === 'GET') return send(200, { success: true, result: { deployments: [{ versions: [{ version_id: 'v-old', percentage: 100 }] }] } });
    if (api[2] === 'deployments') { assert.deepEqual(JSON.parse(body).versions, [{ version_id: 'v-old', percentage: 100 }]); live[api[1]] = 'old'; return send(200, { success: true, result: {} }); }
    uploads.push(JSON.parse(/\{"main_module".*\}/.exec(body)[0])); live[api[1]] = 'new'; send(200, { success: true, result: {} });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${server.address().port}`;
  const out = await new Promise((r) => execFile(process.execPath, ['scripts/deploy.mjs'], { env: { PATH: process.env.PATH, CLOUDFLARE_API: at + '/api', HEALTH_URL: at + '/site/NAME', PAUSE_MS: '5', CLOUDFLARE_API_TOKEN: 'token', CLOUDFLARE_ACCOUNT_ID: 'acc', BUILD: NEW, ...env } }, (e, stdout, stderr) => r({ code: e?.code ?? 0, text: stdout + stderr })));
  server.close();
  return { ...out, live, log, uploads };
}
test('deploys to staging first and keeps every setting and secret', async () => {
  const r = await run();
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(r.live, { 'uaiw-staging': 'new', uaiw: 'new' });
  assert.deepEqual(r.uploads[1].bindings, [{ type: 'inherit', name: 'DB' }, { type: 'inherit', name: 'MASTER_KEY' }, { type: 'plain_text', name: 'BUILD', text: NEW }]);
});
test('a version that fails on staging never reaches production', async () => {
  const r = await run({ broken: 'uaiw-staging' });
  assert.equal(r.code, 1); assert.match(r.text, /earlier version is live again/);
  assert.deepEqual(r.live, { 'uaiw-staging': 'old', uaiw: 'old' }); assert.ok(!r.log.includes('PUT uaiw'));
});
test('a version that fails in production is undone', async () => {
  const r = await run({ broken: 'uaiw' });
  assert.equal(r.code, 1); assert.deepEqual(r.live, { 'uaiw-staging': 'new', uaiw: 'old' });
});
test('without a token, or with a wrong one, nothing changes', async () => {
  for (const CLOUDFLARE_API_TOKEN of ['', 'wrong']) { const r = await run({ env: { CLOUDFLARE_API_TOKEN } }); assert.equal(r.code, 1); assert.deepEqual(r.uploads, []); assert.ok(!r.text.includes('Bearer')); }
});
