// The second way in, with no gateway anywhere: the real relay on a Node server, in front of the real engine code.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Client } from '@modelcontextprotocol/client';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { buildRelay } from '../scripts/build.mjs';
import { makeGoogle, OWNER } from './gas.mjs';

const EXEC = 'https://script.google.com/macros/s/AKfycbTESTTESTTESTTESTTEST/exec';
const real = globalThis.fetch; let g, server, at, sent = [];
const sign = (key, parts) => crypto.createHmac('sha256', key).update(parts.join('\n')).digest('hex');
/** A request as the paired gateway sends it. */
const gateway = (body) => { const raw = JSON.stringify(body), ts = String(g.clock), nonce = crypto.randomUUID(); return JSON.parse(g.engine.handle(JSON.stringify({ ts, nonce, body: raw, sig: sign(g.key, ['gateway', ts, nonce, raw]) }))); };
const create = (role, days = 30) => { const r = gateway({ op: 'recovery', action: 'create', name: 'test ' + role, role, days }).result; return { ...r, token: 'axr1_' + Buffer.from(JSON.stringify({ u: EXEC, i: r.id, k: r.key, r: role })).toString('base64url') }; };
const use = async (token, name, args = {}) => { const r = await real(at + '/api/v1/tools/' + name, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify(args) }); return { status: r.status, ...(await r.json()) }; };

before(async () => {
  await buildRelay();
  g = makeGoogle().install(); g.quiet(); g.engine.tick('trigger', 300000);
  globalThis.fetch = async (url, init) => { if (String(url) !== EXEC) return real(url, init); sent.push(init.body); g.clock = Date.now(); return new Response(g.engine.handle(init.body)); };
  ({ server } = await import('../fallback/server.mjs'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); at = 'http://127.0.0.1:' + server.address().port;
});
after(() => { globalThis.fetch = real; server.close(); });

test('without a valid key nothing reaches the engine', async () => {
  assert.equal((await real(at + '/')).status, 200);
  assert.equal((await real(at + '/health')).status, 200);
  const other = 'axr1_' + Buffer.from(JSON.stringify({ u: 'https://evil.example/exec', i: 'a'.repeat(16), k: 'b'.repeat(64), r: 'owner' })).toString('base64url');
  for (const t of ['x', 'axr1_' + 'A'.repeat(60), other]) assert.equal((await use(t, 'status')).status, 401);
  assert.equal(sent.length, 0);
  const forged = 'axr1_' + Buffer.from(JSON.stringify({ u: EXEC, i: 'a'.repeat(16), k: 'b'.repeat(64), r: 'owner' })).toString('base64url');
  assert.equal((await use(forged, 'status')).status, 401, 'the engine refuses a key it did not make');
});

test('the owner key runs and stops work, and cannot change credentials', async () => {
  const { token } = create('owner');
  assert.equal((await use(token, 'status')).result.storage, 'Google Drive');
  assert.equal((await use(token, 'task_create', { kind: 'external', title: 'made during an outage' })).status, 200);
  assert.ok((await use(token, 'task_list')).result.tasks.some((t) => t.title === 'made during an outage'));
  assert.equal((await use(token, 'emergency_stop')).status, 200);
  assert.equal((await use(token, 'emergency_resume')).status, 200);
  for (const [n, a] of [['connector_set', { name: 'groq', value: { key: 'x' } }], ['provider_set', { id: 'gemini', enabled: true }], ['project_save', { id: 'x' }], ['gmail_search', { query: 'x' }]]) assert.equal((await use(token, n, a)).status, 403, n);
});

test('the role is the one the engine stored, and the pairing key and other operations stay out of reach', async () => {
  const k = create('reader');
  const lie = 'axr1_' + Buffer.from(JSON.stringify({ u: EXEC, i: k.id, k: k.key, r: 'owner' })).toString('base64url');
  assert.equal((await use(lie, 'task_create', { kind: 'external', title: 'x' })).status, 403);
  const direct = (label, body) => { const raw = JSON.stringify(body), ts = String(g.clock), nonce = crypto.randomUUID(); return JSON.parse(g.engine.handle(JSON.stringify({ rk: k.id, ts, nonce, body: raw, sig: sign(k.key, [label, ts, nonce, raw]) }))); };
  assert.equal(direct('recovery', { op: 'recovery', action: 'create', name: 'x', role: 'owner' }).error, 'forbidden');
  assert.equal(direct('recovery', { op: 'update', code: 'x', sha: 'x' }).error, 'forbidden');
  assert.equal(direct('recovery', { op: 'call', tool: 'connector_set', args: {}, who: OWNER }).error, 'forbidden');
  assert.equal(direct('gateway', { op: 'call', tool: 'status' }).error, 'unauthorized');
  assert.equal(JSON.parse(g.engine.handle(sent.at(-1))).error, 'replayed');
});

test('a removed or expired key stops at once', async () => {
  const a = create('agent'), b = create('agent', 1);
  assert.equal((await use(a.token, 'status')).status, 200);
  assert.ok(!JSON.stringify(gateway({ op: 'recovery', action: 'list' })).includes(a.key));
  gateway({ op: 'recovery', action: 'remove', id: a.id });
  assert.equal((await use(a.token, 'status')).status, 401);
  const now = g.clock; g.clock = now + 2 * 864e5;
  const raw = '{"op":"call","tool":"status"}', ts = String(g.clock);
  assert.equal(JSON.parse(g.engine.handle(JSON.stringify({ rk: b.id, ts, nonce: 'n1', body: raw, sig: sign(b.key, ['recovery', ts, 'n1', raw]) }))).error, 'unauthorized');
  g.clock = now;
});

test('a real MCP client works through the relay', async () => {
  const { token } = create('agent');
  const c = new Client({ name: 'test', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(at + '/mcp'), { requestInit: { headers: { authorization: 'Bearer ' + token } } }));
  const { tools } = await c.listTools();
  assert.ok(tools.some((t) => t.name === 'task_claim') && !tools.some((t) => /^(gmail|youtube)_|provider_set/.test(t.name)));
  const r = await c.callTool({ name: 'memory_save', arguments: { key: 'outage', value: 'saved through the relay' } });
  assert.ok(!r.isError, JSON.stringify(r));
  assert.equal(g.engine.call('memory_read', { key: 'outage' }, OWNER).value, 'saved through the relay');
  await c.close();
});
