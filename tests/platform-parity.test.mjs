import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { createProdMcpAdapter, DEV_MCP_READONLY_TOOLS, DEV_MCP_WORK_TOOLS } from '../dev/mcp-adapter.mjs';

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function stretch(pass, state) {
  const key = await new Promise((resolve, reject) => {
    crypto.pbkdf2(
      pass.normalize('NFKC'),
      state.salt,
      state.iterations,
      32,
      'sha256',
      (err, buf) => (err ? reject(err) : resolve(buf.toString('hex'))),
    );
  });
  return key;
}

async function startServer(extraEnv = {}) {
  const port = await freePort();
  const claimCode = 'test_claim_' + crypto.randomBytes(8).toString('hex');
  const child = spawn(process.execPath, ['server.mjs'], {
    env: {
      ...process.env,
      PORT: '8080',
      DEV_PORT: String(port),
      HOST: '127.0.0.1',
      PERSIST_DEV_DB: 'false',
      INITIAL_CLAIM_CODE: claimCode,
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`Server did not boot in time.\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
    }, 20000);
    const poll = setInterval(() => {
      if (stdout.includes('listening on')) {
        clearInterval(poll);
        clearTimeout(timer);
        resolve();
      }
      if (child.exitCode !== null) {
        clearInterval(poll);
        clearTimeout(timer);
        reject(new Error(`Server exited ${child.exitCode}.\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
      }
    }, 100);
  });

  const base = `http://127.0.0.1:${port}`;
  async function stop() {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((r) => child.once('exit', r));
    }
  }
  async function claimOwner() {
    const stateRes = await fetch(`${base}/api/auth/state`);
    const state = await stateRes.json();
    const key = await stretch('owner-strong-passphrase-2026', state);
    const claimRes = await fetch(`${base}/api/auth/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ code: claimCode, key }),
    });
    assert.equal(claimRes.status, 200, await claimRes.clone().text());
    const cookie = (claimRes.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ');
    const data = await claimRes.json();
    return {
      cookie,
      csrf: data.csrf,
      async json(path, body, method = body === undefined ? 'GET' : 'POST') {
        const res = await fetch(`${base}${path}`, {
          method,
          headers: {
            cookie,
            origin: base,
            ...(body !== undefined ? { 'content-type': 'application/json', 'x-csrf': data.csrf } : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        const text = await res.text();
        let parsed = null;
        try { parsed = JSON.parse(text); } catch { parsed = { raw: text }; }
        return { status: res.status, data: parsed };
      },
    };
  }
  return { base, stop, claimOwner, stdout: () => stdout };
}

test('MCP adapter blocks writes by default, requires per-call confirmation, and permanently blocks destructive tools', async () => {
  const calls = [];
  const fakeFetch = async (_url, init) => {
    calls.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '{"ok":true}' }] } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  assert.equal(DEV_MCP_READONLY_TOOLS.length, 33);
  assert.ok(DEV_MCP_WORK_TOOLS.includes('task_create'));
  assert.ok(!DEV_MCP_WORK_TOOLS.includes('backup_restore'));
  assert.ok(!DEV_MCP_WORK_TOOLS.includes('gmail_send'));
  assert.ok(!DEV_MCP_WORK_TOOLS.includes('github_merge'));

  const roAdapter = createProdMcpAdapter({
    url: 'https://uaiw.pawansatoshi.workers.dev/mcp',
    token: 'tok_secret_value_123456',
    allowWrites: false,
    fetchImpl: fakeFetch,
  });
  await assert.rejects(() => roAdapter.callAuthorizedTool('task_create', { title: 'hi' }, { confirm: true }), (e) => e.status === 403 && e.code === 'writes_disabled');
  await assert.rejects(() => roAdapter.callAuthorizedTool('backup_restore', { id: 'x' }, { confirm: true }), (e) => e.status === 403 && e.code === 'blocked_tool');

  const rwAdapter = createProdMcpAdapter({
    url: 'https://uaiw.pawansatoshi.workers.dev/mcp',
    token: 'tok_secret_value_123456',
    allowWrites: true,
    fetchImpl: fakeFetch,
  });
  await assert.rejects(() => rwAdapter.callAuthorizedTool('task_create', { title: 'hi' }, { confirm: false }), (e) => e.status === 409 && e.code === 'confirmation_required');
  await assert.rejects(() => rwAdapter.callAuthorizedTool('gmail_send', {}, { confirm: true }), (e) => e.status === 403 && e.code === 'blocked_tool');

  const ok = await rwAdapter.callAuthorizedTool('task_create', { title: 'safe task' }, { confirm: true });
  assert.ok(ok);
  assert.equal(calls.length, 1);
});

test('Full platform parity: 31 roles, D1 tasks/schedules, Public Edition strict isolation, MCP Hub lifecycle, SSRF guards, and free AI router', async () => {
  const srv = await startServer();
  try {
    const owner = await srv.claimOwner();

    // 1. All 31 specialist roles served from bundled shared/roles.json
    const rolesRes = await owner.json('/api/workspace/roles');
    assert.equal(rolesRes.status, 200);
    assert.equal(rolesRes.data.count, 31);
    const chiefs = rolesRes.data.roles.filter((r) => r.chief === 'coordinator');
    assert.equal(chiefs.length, 6);

    // 2. Local D1 tasks create/get/cancel/retry & schedules seeding/toggle
    const tCreate = await owner.json('/api/workspace/tasks', { kind: 'ai_team', title: 'Parity verification mission', input: { goal: 'Check all routes' } });
    assert.equal(tCreate.status, 201);
    const tid = tCreate.data.id;
    assert.ok(tCreate.data.team.length >= 3);
    assert.equal((await owner.json(`/api/workspace/tasks/${tid}`)).data.status, 'queued');
    assert.equal((await owner.json(`/api/workspace/tasks/${tid}/cancel`, {})).data.status, 'cancelled');
    assert.equal((await owner.json(`/api/workspace/tasks/${tid}/retry`, {})).data.status, 'queued');

    const scheds = await owner.json('/api/workspace/schedules');
    assert.equal(scheds.status, 200);
    assert.equal(scheds.data.schedules.length, 8);
    const firstSched = scheds.data.schedules[0];
    const toggled = await owner.json('/api/workspace/schedules/toggle', { id: firstSched.id, enabled: false });
    assert.equal(toggled.data.enabled, false);

    // 3. Free AI failover router: local deterministic math first, encrypted key storage, honest fallback without live key
    const chat = await owner.json('/api/workspace/chats', { title: 'New chat', mode: 'coding' });
    assert.equal(chat.status, 201);
    const mathReply = await owner.json(`/api/workspace/chats/${chat.data.id}/messages`, { content: 'frac: 1/3 + 1/6', mode: 'quick' });
    assert.equal(mathReply.status, 201);
    assert.match(mathReply.data.assistant.content, /^1\/2\b/);

    const openReply = await owner.json(`/api/workspace/chats/${chat.data.id}/messages`, { content: 'Draft a custom roadmap for our internal Q3 product launch', mode: 'coding', privacy: 'public' });
    assert.equal(openReply.status, 201);
    assert.equal(openReply.data.assistant.kind, 'router_notice');
    assert.match(openReply.data.assistant.content, /connect a free provider in Settings/i);

    // Provider key requires no_billing_confirmed and stores masked hint only
    const badKey = await owner.json('/api/workspace/provider-keys', { provider: 'gemini', key: 'AIzaSyFakeKeyValue123456', no_billing_confirmed: false });
    assert.equal(badKey.status, 400);
    const savedKey = await owner.json('/api/workspace/provider-keys', { provider: 'gemini', key: 'AIzaSyFakeKeyValue123456', no_billing_confirmed: true });
    assert.equal(savedKey.status, 200);
    assert.equal(savedKey.data.hint, '…3456');
    const keyHints = await owner.json('/api/workspace/provider-keys');
    assert.equal(keyHints.data.keys.gemini.hint, '…3456');
    assert.ok(!JSON.stringify(keyHints.data).includes('AIzaSyFakeKeyValue123456'));
    await owner.json('/api/workspace/provider-keys', { provider: 'gemini', delete: true });

    // 4. Public Edition invite-only registration + atomic single-use + strict cross-tenant isolation
    const invA = await owner.json('/api/public/invites', { label: 'Member A', days: 7 });
    const invB = await owner.json('/api/public/invites', { label: 'Member B', days: 7 });
    assert.equal(invA.status, 201);
    assert.equal(invB.status, 201);

    const regA = await fetch(`${srv.base}/api/public/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ invite_code: invA.data.invite_code, email: 'alice@example.com', display_name: 'Alice', password: 'alice-long-password-1' }),
    });
    assert.equal(regA.status, 201);
    const alice = await regA.json();

    // Reusing invite code must fail
    const reuse = await fetch(`${srv.base}/api/public/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ invite_code: invA.data.invite_code, email: 'eve@example.com', display_name: 'Eve', password: 'eve-long-password-1' }),
    });
    assert.equal(reuse.status, 403);

    const regB = await fetch(`${srv.base}/api/public/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ invite_code: invB.data.invite_code, email: 'bob@example.com', display_name: 'Bob', password: 'bob-long-password-12' }),
    });
    assert.equal(regB.status, 201);
    const bob = await regB.json();

    const asMember = async (tok, path, body, method = body === undefined ? 'GET' : 'POST') => {
      const res = await fetch(`${srv.base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${tok}`,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, data: await res.json() };
    };

    // Member cannot access owner-only invite admin or owner-only marketplace items
    assert.equal((await asMember(alice.token, '/api/public/invites')).status, 403);
    const aliceHub = await asMember(alice.token, '/api/mcphub/overview');
    assert.equal(aliceHub.status, 200);
    assert.ok(!aliceHub.data.marketplace.some((m) => m.owner_only), 'owner_only MCP marketplace entry must be hidden from members');

    // Member A creates memory & custom tool; Member B must NOT see them
    await asMember(alice.token, '/api/public/memories', { key: 'alice_note', value: 'private-to-alice' });
    const aliceTool = await asMember(alice.token, '/api/mcphub/custom-tools', {
      name: 'alice_greet',
      description: 'Greet input',
      permission: 'readonly',
      handler_type: 'template',
      template: 'Hello {{input}}',
    });
    assert.equal(aliceTool.status, 201);

    const bobMems = await asMember(bob.token, '/api/public/memories');
    assert.equal(bobMems.data.memories.length, 0);
    const bobHub = await asMember(bob.token, '/api/mcphub/overview');
    assert.equal(bobHub.data.custom_tools.length, 0);
    const bobDelAliceTool = await asMember(bob.token, '/api/mcphub/custom-tools/delete', { id: aliceTool.data.id });
    assert.equal(bobDelAliceTool.status, 404);

    // 5. MCP Hub SSRF guard blocks http://, loopback, metadata, private IPs
    for (const badUrl of ['http://example.com/mcp', 'https://127.0.0.1/mcp', 'https://169.254.169.254/latest', 'https://10.0.0.1/mcp', 'https://user:pass@example.com/mcp']) {
      const r = await asMember(alice.token, '/api/mcphub/servers', { name: 'Bad', url: badUrl, auth_type: 'none' });
      assert.equal(r.status, 400, `Expected SSRF block for ${badUrl}`);
    }

    // 6. MCP Hub scoped token + JSON-RPC /mcp/hub lifecycle + allowlist + revocation + audit
    const roTok = await asMember(alice.token, '/api/mcphub/tokens', { name: 'RO Client', mode: 'readonly', days: 7 });
    assert.equal(roTok.status, 201);
    assert.ok(roTok.data.token.startsWith('amh_'));

    const hubRpc = async (tok, method, params = {}) => {
      const res = await fetch(`${srv.base}/mcp/hub`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      return { status: res.status, data: await res.json() };
    };

    const init = await hubRpc(roTok.data.token, 'initialize');
    assert.equal(init.status, 200);
    assert.ok(init.data.result.serverInfo);

    const list = await hubRpc(roTok.data.token, 'tools/list');
    assert.equal(list.status, 200);
    const toolNames = list.data.result.tools.map((t) => t.name);
    assert.ok(toolNames.includes('intel_eval'));
    assert.ok(toolNames.includes('alice_greet'));
    assert.ok(!toolNames.includes('memory_save'));

    const evalOk = await hubRpc(roTok.data.token, 'tools/call', { name: 'intel_eval', arguments: { query: 'frac: 1/3 + 1/6' } });
    assert.equal(evalOk.status, 200);
    assert.match(evalOk.data.result.content[0].text, /1\/2/);

    const customOk = await hubRpc(roTok.data.token, 'tools/call', { name: 'alice_greet', arguments: { input: 'AXIOM' } });
    assert.equal(customOk.status, 200);
    assert.equal(JSON.parse(customOk.data.result.content[0].text).output, 'Hello AXIOM');

    const denied = await hubRpc(roTok.data.token, 'tools/call', { name: 'memory_save', arguments: { key: 'x', value: 'y' } });
    assert.equal(denied.status, 403);

    // Revoking immediately blocks subsequent calls
    assert.equal((await asMember(alice.token, '/api/mcphub/tokens/revoke', { id: roTok.data.id })).status, 200);
    assert.equal((await hubRpc(roTok.data.token, 'tools/list')).status, 401);

    // Audit log recorded lifecycle events without leaking the raw token
    const finalHub = await asMember(alice.token, '/api/mcphub/overview');
    assert.ok(finalHub.data.audit.length >= 3);
    assert.ok(!JSON.stringify(finalHub.data).includes(roTok.data.token));

    // 7. New deterministic intel checks: trailing ?, combinatorics, compound interest
    for (const [q, re] of [
      ['8+33333?', /^33341\b/],
      ['5C2', /^10\b/],
      ['5P2', /^20\b/],
      ['compound: 1000 10% 2', /1210/],
    ]) {
      const r = await owner.json('/api/workspace/intel', { query: q });
      assert.equal(r.status, 200);
      assert.match(String(r.data.answer), re, `Expected ${q} to match ${re}, got ${r.data.answer}`);
    }

    // 8. Member /api/workspace/* isolation (chats, schedules without PK collision, metrics) + zero owner GEMINI_API_KEY leakage
    const aliceChat = await asMember(alice.token, '/api/workspace/chats', { title: 'Alice private', mode: 'quick' });
    assert.equal(aliceChat.status, 201);
    const aliceMsg = await asMember(alice.token, `/api/workspace/chats/${aliceChat.data.id}/messages`, { content: '8+33333?', mode: 'quick' });
    assert.equal(aliceMsg.status, 201);
    assert.match(aliceMsg.data.assistant.content, /^33341\b/);
    const bobChats = await asMember(bob.token, '/api/workspace/chats');
    assert.equal(bobChats.data.conversations.length, 0);
    const ownerChats = await owner.json('/api/workspace/chats');
    assert.ok(!ownerChats.data.conversations.some((c) => c.id === aliceChat.data.id));

    const aliceScheds = await asMember(alice.token, '/api/workspace/schedules');
    assert.equal(aliceScheds.status, 200);
    assert.equal(aliceScheds.data.schedules.length, 8);
    assert.ok(aliceScheds.data.schedules[0].id.startsWith(alice.account.id + '_'));

    const aliceKeys = await asMember(alice.token, '/api/workspace/provider-keys');
    assert.equal(aliceKeys.status, 200);
    assert.equal(Boolean(aliceKeys.data.keys.gemini?.configured), false);

    const aliceMetrics = await asMember(alice.token, '/api/workspace/metrics');
    assert.equal(aliceMetrics.status, 200);
    assert.equal(aliceMetrics.data.counts.conversations, 1);
    assert.equal(aliceMetrics.data.providers_configured.gemini, false);
    assert.equal(aliceMetrics.data.benchmark.passed, 18);
    assert.equal(aliceMetrics.data.benchmark.total, 18);

    // 9. Portable Vault export/import: credential-free, idempotent, respects tombstones
    await owner.json('/api/workspace/memories', { key: 'vault_keep', value: 'durable-value' });
    const exportRes = await owner.json('/api/workspace/export');
    assert.equal(exportRes.status, 200);
    assert.equal(exportRes.data.format, 'axiom-vault-v1');
    assert.equal(exportRes.data.contains_credentials, false);
    assert.ok(exportRes.data.conversations.some((c) => c.id === chat.data.id));
    await owner.json(`/api/workspace/chats/${chat.data.id}/delete`, {});
    const importRes = await owner.json('/api/workspace/import', exportRes.data);
    assert.equal(importRes.status, 200);
    assert.equal(importRes.data.skipped_tombstoned, 1);
    const afterChats = await owner.json('/api/workspace/chats');
    assert.ok(!afterChats.data.conversations.some((c) => c.id === chat.data.id));

    // 10. Cookie-authenticated member POST requires x-csrf header
    const cookieLogin = await fetch(`${srv.base}/api/public/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com', password: 'alice-long-password-1' }),
    });
    assert.equal(cookieLogin.status, 200);
    const aliceCookie = (cookieLogin.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ');
    const cookieLoginData = await cookieLogin.json();
    const noCsrf = await fetch(`${srv.base}/api/public/memories`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: aliceCookie },
      body: JSON.stringify({ key: 'csrf_test', value: 'blocked' }),
    });
    assert.equal(noCsrf.status, 403);
    assert.equal((await noCsrf.json()).error, 'csrf');
    const withCsrf = await fetch(`${srv.base}/api/public/memories`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: aliceCookie, 'x-csrf': cookieLoginData.csrf },
      body: JSON.stringify({ key: 'csrf_test', value: 'allowed' }),
    });
    assert.equal(withCsrf.status, 201);

    // 11. Member password rotation revokes prior sessions and issues working new session
    const pwRes = await asMember(alice.token, '/api/public/password', {
      current_password: 'alice-long-password-1',
      new_password: 'alice-rotated-password-2',
    });
    assert.equal(pwRes.status, 200);
    assert.ok(pwRes.data.token && pwRes.data.token !== alice.token);
    assert.equal((await asMember(alice.token, '/api/public/me')).status, 401);
    assert.equal((await asMember(pwRes.data.token, '/api/public/me')).status, 200);
  } finally {
    await srv.stop();
  }
});

test('Owner env GEMINI_API_KEY is available only to owner and never exposed to Public Edition members', async () => {
  const srv = await startServer({ GEMINI_API_KEY: 'AIzaSyFakeOwnerOnlyEnvKey9999' });
  try {
    const owner = await srv.claimOwner();
    const ownerMetrics = await owner.json('/api/workspace/metrics');
    assert.equal(ownerMetrics.status, 200);
    assert.equal(ownerMetrics.data.providers_configured.gemini, true);
    const ownerAutoRoute = await owner.json('/api/workspace/providers/route', { task_kind: 'chat', sample_text: 'Explain photosynthesis briefly' });
    assert.equal(ownerAutoRoute.data.scope, 'public');
    assert.equal(ownerAutoRoute.data.provider, 'gemini');
    const ownerSecretRoute = await owner.json('/api/workspace/providers/route', { task_kind: 'chat', sample_text: 'My Aadhaar number is 1234 5678 9012' });
    assert.equal(ownerSecretRoute.data.scope, 'confidential');
    assert.equal(ownerSecretRoute.data.provider, null);

    const inv = await owner.json('/api/public/invites', { label: 'Iso', days: 2 });
    const reg = await fetch(`${srv.base}/api/public/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ invite_code: inv.data.invite_code, email: 'iso@example.com', display_name: 'Iso', password: 'isolated-password-123' }),
    });
    assert.equal(reg.status, 201);
    const member = await reg.json();

    const mMetrics = await fetch(`${srv.base}/api/workspace/metrics`, {
      headers: { authorization: `Bearer ${member.token}` },
    }).then((r) => r.json());
    assert.equal(mMetrics.providers_configured.gemini, false);

    const mKeys = await fetch(`${srv.base}/api/workspace/provider-keys`, {
      headers: { authorization: `Bearer ${member.token}` },
    }).then((r) => r.json());
    assert.equal(Boolean(mKeys.keys.gemini?.configured), false);
    assert.ok(!JSON.stringify(mKeys).includes('AIzaSyFakeOwnerOnlyEnvKey9999'));
  } finally {
    await srv.stop();
  }
});

test('P7 & P7.1: Unicode/Hindi math, >40KB chunked attachments with cross-tenant denial & delete, privacy-aware auto routing, and honest Google OIDC status', async () => {
  const srv = await startServer();
  try {
    const owner = await srv.claimOwner();

    // 1. Unicode & Hindi natural-language arithmetic (zero eval, zero hardcoded answers)
    for (const [q, expected] of [
      ['888 × 999 कितना है?', '887112'],
      ['८८८ × ९९९ कितना है?', '887112'],
      ['12 ÷ 4 कितना होता है?', '3'],
      ['400 का 25%', '100'],
      ['25% of 400', '100'],
      ['what is 15^2?', '225'],
      ['1,000 + 2,500', '3500'],
    ]) {
      const r = await owner.json('/api/workspace/intel', { query: q });
      assert.equal(r.status, 200);
      assert.equal(r.data.ok, true, `Expected ${q} to succeed, got ${JSON.stringify(r.data)}`);
      assert.equal(String(r.data.answer), expected, `Expected ${q} -> ${expected}, got ${r.data.answer}`);
    }

    // 2. Large >40 KB chunked attachment (320 KB, 2 chunks) + segment indexing + chat linking + delete
    const bigText = ('AXIOM-SEGMENT-NEEDLE-9981 verification line.\n' + 'Lorem ipsum dolor sit amet engineering test.\n'.repeat(20)).repeat(380);
    const buf = Buffer.from(bigText, 'utf8');
    assert.ok(buf.byteLength > 300_000, `Expected >300KB buffer, got ${buf.byteLength}`);

    const init = await owner.json('/api/workspace/attachments/init', {
      name: 'large-engineering-doc.txt',
      mime: 'text/plain',
      size: buf.byteLength,
      sha256: 'sha_test_large_320k',
    });
    assert.equal(init.status, 201);
    const attId = init.data.id;
    const chunkSize = init.data.chunk_size;
    let chunkIdx = 0;
    for (let off = 0; off < buf.byteLength; off += chunkSize) {
      const slice = buf.subarray(off, off + chunkSize);
      const cr = await fetch(`${srv.base}/api/workspace/attachments/${attId}/chunk`, {
        method: 'POST',
        headers: {
          cookie: owner.cookie,
          origin: srv.base,
          'x-csrf': owner.csrf,
          'x-chunk-index': String(chunkIdx++),
          'content-type': 'application/octet-stream',
        },
        body: slice,
      });
      assert.equal(cr.status, 200);
    }
    assert.ok(chunkIdx >= 2, 'Expected multi-chunk upload');

    const comp = await owner.json(`/api/workspace/attachments/${attId}/complete`, {});
    assert.equal(comp.status, 200);
    assert.equal(comp.data.status, 'ready');
    assert.equal(comp.data.analyzed_status, 'text_indexed');
    assert.ok(comp.data.segments >= 1);

    // Download includes nosniff
    const dl = await fetch(`${srv.base}/api/workspace/attachments/${attId}/download`, {
      headers: { cookie: owner.cookie },
    });
    assert.equal(dl.status, 200);
    assert.equal(dl.headers.get('x-content-type-options'), 'nosniff');

    // Sending chat with attachment_ids records manifest without 40 KB cutoff
    const chat = await owner.json('/api/workspace/chats', { title: 'Attachment test', mode: 'research' });
    const msg = await owner.json(`/api/workspace/chats/${chat.data.id}/messages`, {
      content: 'Summarize the needle line from the attached file',
      mode: 'research',
      attachment_ids: [attId],
    });
    assert.equal(msg.status, 201);
    assert.equal(msg.data.attachments.length, 1);
    assert.equal(msg.data.attachments[0].id, attId);
    assert.match(msg.data.assistant.content, /saved securely and indexed/i);

    // Cross-tenant member CANNOT download or delete owner attachment
    const inv = await owner.json('/api/public/invites', { label: 'AttIso', days: 2 });
    const reg = await fetch(`${srv.base}/api/public/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ invite_code: inv.data.invite_code, email: 'att@example.com', display_name: 'Att', password: 'att-password-12345' }),
    }).then((r) => r.json());
    const memberDl = await fetch(`${srv.base}/api/workspace/attachments/${attId}/download`, {
      headers: { authorization: `Bearer ${reg.token}` },
    });
    assert.equal(memberDl.status, 404);
    const memberDel = await fetch(`${srv.base}/api/workspace/attachments/${attId}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${reg.token}` },
    });
    assert.equal(memberDel.status, 404);

    // Owner DELETE removes attachment cleanly
    const ownerDel = await fetch(`${srv.base}/api/workspace/attachments/${attId}`, {
      method: 'DELETE',
      headers: { cookie: owner.cookie, origin: srv.base, 'x-csrf': owner.csrf },
    });
    assert.equal(ownerDel.status, 200);
    const afterDel = await fetch(`${srv.base}/api/workspace/attachments/${attId}/download`, {
      headers: { cookie: owner.cookie },
    });
    assert.equal(afterDel.status, 404);

    // 3. Privacy-aware auto routing defaults to public for non-sensitive queries & fails closed on secrets
    const pubRoute = await owner.json('/api/workspace/providers/route', {
      task_kind: 'chat',
      sample_text: 'Explain photosynthesis briefly',
    });
    assert.equal(pubRoute.status, 200);
    assert.equal(pubRoute.data.scope, 'public');
    assert.ok(Array.isArray(pubRoute.data.skipped));

    const secRoute = await owner.json('/api/workspace/providers/route', {
      task_kind: 'chat',
      sample_text: 'My Aadhaar number is 1234 5678 9012',
    });
    assert.equal(secRoute.status, 200);
    assert.equal(secRoute.data.scope, 'confidential');
    assert.equal(secRoute.data.provider, null);

    // 4. Live research endpoint blocks secrets cleanly
    const secRes = await owner.json('/api/workspace/research', { query: 'sk-1234567890abcdefghijklmnop latest news' });
    assert.equal(secRes.status, 403);
    assert.equal(secRes.data.error, 'privacy_blocked');

    // 5. Genuine Google OIDC status is honest (never simulated login)
    const gStat = await fetch(`${srv.base}/api/public/auth/google/status`).then((r) => r.json());
    assert.equal(gStat.configured, false);
    assert.ok(Array.isArray(gStat.setup_steps) && gStat.setup_steps.length >= 2);
    const gStart = await fetch(`${srv.base}/api/public/auth/google/start`);
    assert.equal(gStart.status, 503);
  } finally {
    await srv.stop();
  }
});
