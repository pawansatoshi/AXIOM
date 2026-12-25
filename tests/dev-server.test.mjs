import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import net from 'node:net';
import { spawn } from 'node:child_process';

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

async function startDevServer(extraEnv = {}) {
  const port = await freePort();
  const child = spawn(process.execPath, ['server.mjs'], {
    env: {
      ...process.env,
      PORT: '8080',
      DEV_PORT: String(port),
      HOST: '127.0.0.1',
      PERSIST_DEV_DB: 'false',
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
      reject(new Error(`Server did not start in time. stderr=${stderr} stdout=${stdout}`));
    }, 15000);
    const poll = setInterval(() => {
      if (stdout.includes('listening on')) {
        clearInterval(poll);
        clearTimeout(timer);
        resolve();
      }
      if (child.exitCode !== null) {
        clearInterval(poll);
        clearTimeout(timer);
        reject(new Error(`Server exited early (${child.exitCode}). stderr=${stderr}`));
      }
    }, 50);
  });

  const base = `http://127.0.0.1:${port}`;
  const stop = () => new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once('exit', resolve);
    child.kill('SIGTERM');
    setTimeout(() => child.kill('SIGKILL'), 3000).unref();
  });
  return { base, stdout: () => stdout, stderr: () => stderr, stop };
}

test('isolated dev server: setup, iframe cookie, permanent lock, login, CSRF and MCP bearer auth', async () => {
  const previewOrigin = 'https://preview.example.run.app';
  const srv = await startDevServer({ PUBLIC_ORIGIN: previewOrigin });
  try {
    // 1. Health check and clean headers
    const health = await fetch(`${srv.base}/health`);
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('mf-content-encoding'), null);
    assert.equal(health.headers.get('x-frame-options'), null);
    assert.equal((await health.json()).ok, true);

    // 2. Unclaimed HTML strips frame-ancestors and injects isolated setup script
    const home = await fetch(`${srv.base}/`);
    assert.equal(home.status, 200);
    assert.equal(home.headers.get('x-frame-options'), null);
    assert.equal(/frame-ancestors/i.test(home.headers.get('content-security-policy') || ''), false);
    assert.match(await home.text(), /<script src="\/__dev\/setup\.js"><\/script>/);

    const setupJs = await fetch(`${srv.base}/__dev/setup.js`);
    assert.equal(setupJs.status, 200);

    // 3. Dev bootstrap route refuses missing Origin, cross-site Origin, non-JSON and bad keys
    const key = crypto.randomBytes(32).toString('hex');
    assert.equal((await fetch(`${srv.base}/__dev/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key }),
    })).status, 403);
    assert.equal((await fetch(`${srv.base}/__dev/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ key }),
    })).status, 403);
    assert.equal((await fetch(`${srv.base}/__dev/claim`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain', origin: previewOrigin },
      body: JSON.stringify({ key }),
    })).status, 403);
    assert.equal((await fetch(`${srv.base}/__dev/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: previewOrigin },
      body: JSON.stringify({ key: 'short' }),
    })).status, 400);

    // 4. Valid claim over simulated HTTPS iframe proxy returns Partitioned SameSite=None cookie
    const claimRes = await fetch(`${srv.base}/__dev/claim`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: previewOrigin,
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'preview.example.run.app',
      },
      body: JSON.stringify({ key }),
    });
    assert.equal(claimRes.status, 200);
    const claimBody = await claimRes.json();
    assert.equal(claimBody.ok, true);
    assert.ok(claimBody.csrf);

    const setCookie = claimRes.headers.get('set-cookie') || '';
    assert.match(setCookie, /^__Host-uaw=/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /Secure/i);
    assert.match(setCookie, /SameSite=None/i);
    assert.match(setCookie, /Partitioned/i);
    const cookiePair = setCookie.split(';')[0];

    // 5. Dev bootstrap routes lock permanently once claimed
    assert.equal((await fetch(`${srv.base}/__dev/setup.js`)).status, 404);
    assert.equal((await fetch(`${srv.base}/__dev/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: previewOrigin },
      body: JSON.stringify({ key }),
    })).status, 404);
    const homeAfter = await (await fetch(`${srv.base}/`)).text();
    assert.equal(homeAfter.includes('/__dev/setup.js'), false);
    assert.equal(homeAfter.includes('/__dev/workspace.js'), false);
    assert.equal(homeAfter.includes('/app.js'), true);

    // Isolated dev MCP and intel endpoints require owner auth and CSRF
    assert.equal((await fetch(`${srv.base}/__dev/mcp/status`)).status, 401);
    const mcpStatus = await fetch(`${srv.base}/__dev/mcp/status`, { headers: { cookie: cookiePair } });
    assert.equal(mcpStatus.status, 200);
    const mcpStatusJson = await mcpStatus.json();
    assert.equal(mcpStatusJson.mode, 'standalone-local');
    assert.equal(mcpStatusJson.production_writes_blocked, true);

    assert.equal((await fetch(`${srv.base}/__dev/mcp/call`, {
      method: 'POST',
      headers: { cookie: cookiePair, 'content-type': 'application/json', origin: previewOrigin },
      body: JSON.stringify({ name: 'status', arguments: {} }),
    })).status, 403);
    assert.equal((await fetch(`${srv.base}/__dev/mcp/call`, {
      method: 'POST',
      headers: { cookie: cookiePair, 'content-type': 'application/json', origin: previewOrigin, 'x-csrf': claimBody.csrf },
      body: JSON.stringify({ name: 'github_commit', arguments: {} }),
    })).status, 403);

    const intelRes = await fetch(`${srv.base}/__dev/intel`, {
      method: 'POST',
      headers: { cookie: cookiePair, 'content-type': 'application/json', origin: previewOrigin, 'x-csrf': claimBody.csrf },
      body: JSON.stringify({ query: '(12 + 8) * 3^2' }),
    });
    assert.equal(intelRes.status, 200);
    assert.equal((await intelRes.json()).answer, '180');

    // Batch 2 durable chat, FTS5 search, memory, lesson, provider router, and benchmark endpoints
    assert.equal((await fetch(`${srv.base}/__dev/chats`)).status, 401);
    assert.equal((await fetch(`${srv.base}/__dev/providers`)).status, 401);
    assert.equal((await fetch(`${srv.base}/__dev/chats`, {
      method: 'POST',
      headers: { cookie: cookiePair, 'content-type': 'application/json', origin: previewOrigin },
      body: JSON.stringify({ title: 'No CSRF' }),
    })).status, 403);

    const chatCreate = await fetch(`${srv.base}/__dev/chats`, {
      method: 'POST',
      headers: { cookie: cookiePair, 'content-type': 'application/json', origin: previewOrigin, 'x-csrf': claimBody.csrf },
      body: JSON.stringify({ title: 'Smoke test chat' }),
    });
    assert.equal(chatCreate.status, 201);
    const createdChat = await chatCreate.json();

    const msgRes = await fetch(`${srv.base}/__dev/chats/${createdChat.id}/messages`, {
      method: 'POST',
      headers: { cookie: cookiePair, 'content-type': 'application/json', origin: previewOrigin, 'x-csrf': claimBody.csrf },
      body: JSON.stringify({ content: 'molar mass: H2O' }),
    });
    assert.equal(msgRes.status, 201);
    const msgJson = await msgRes.json();
    assert.match(msgJson.assistant.content, /18\.015 g\/mol/);

    const searchRes = await fetch(`${srv.base}/__dev/search?q=18.015`, { headers: { cookie: cookiePair } });
    assert.equal(searchRes.status, 200);
    const searchJson = await searchRes.json();
    assert.equal(searchJson.coverage.returned, 1);
    assert.equal(searchJson.results[0].conversation_id, createdChat.id);

    const badMem = await fetch(`${srv.base}/__dev/memories`, {
      method: 'POST',
      headers: { cookie: cookiePair, 'content-type': 'application/json', origin: previewOrigin, 'x-csrf': claimBody.csrf },
      body: JSON.stringify({ key: 'token', value: 'sk-1234567890abcdefghijklmnop' }),
    });
    assert.equal(badMem.status, 400);

    const okMem = await fetch(`${srv.base}/__dev/memories`, {
      method: 'POST',
      headers: { cookie: cookiePair, 'content-type': 'application/json', origin: previewOrigin, 'x-csrf': claimBody.csrf },
      body: JSON.stringify({ key: 'device', value: 'POCO C51' }),
    });
    assert.equal(okMem.status, 200);

    const lsnRes = await fetch(`${srv.base}/__dev/lessons`, {
      method: 'POST',
      headers: { cookie: cookiePair, 'content-type': 'application/json', origin: previewOrigin, 'x-csrf': claimBody.csrf },
      body: JSON.stringify({ title: 'Test lesson', root_cause: 'Missing check', fix: 'Added guard', verified: true }),
    });
    assert.equal(lsnRes.status, 201);

    const routeRes = await fetch(`${srv.base}/__dev/providers/route`, {
      method: 'POST',
      headers: { cookie: cookiePair, 'content-type': 'application/json', origin: previewOrigin, 'x-csrf': claimBody.csrf },
      body: JSON.stringify({ task_kind: 'deterministic', privacy: 'confidential' }),
    });
    assert.equal(routeRes.status, 200);
    assert.equal((await routeRes.json()).provider, 'local-deterministic');

    const benchRes = await fetch(`${srv.base}/__dev/benchmark`, {
      method: 'POST',
      headers: { cookie: cookiePair, 'content-type': 'application/json', origin: previewOrigin, 'x-csrf': claimBody.csrf },
      body: '{}',
    });
    assert.equal(benchRes.status, 200);
    const benchJson = await benchRes.json();
    assert.equal(benchJson.passed, benchJson.total);
    assert.equal(benchJson.accuracy, 1);

    // Unified real production /api/workspace/* routes (auth, CSRF, D1, FTS5, tombstones, benchmark)
    assert.equal((await fetch(`${srv.base}/api/workspace/chats`)).status, 401);
    const wsChatRes = await fetch(`${srv.base}/api/workspace/chats`, {
      method: 'POST',
      headers: { cookie: cookiePair, 'content-type': 'application/json', origin: previewOrigin, 'x-csrf': claimBody.csrf },
      body: JSON.stringify({ id: 'chat_tombstoneTest01', title: 'Unified chat', mode: 'coding' }),
    });
    assert.equal(wsChatRes.status, 201);
    const wsMsgRes = await fetch(`${srv.base}/api/workspace/chats/chat_tombstoneTest01/messages`, {
      method: 'POST',
      headers: { cookie: cookiePair, 'content-type': 'application/json', origin: previewOrigin, 'x-csrf': claimBody.csrf },
      body: JSON.stringify({ content: 'frac: 1/3 + 1/6', idempotency_key: 'ws-idem-1' }),
    });
    assert.equal(wsMsgRes.status, 201);
    assert.match((await wsMsgRes.json()).assistant.content, /^1\/2\b/);
    const wsDup = await fetch(`${srv.base}/api/workspace/chats/chat_tombstoneTest01/messages`, {
      method: 'POST',
      headers: { cookie: cookiePair, 'content-type': 'application/json', origin: previewOrigin, 'x-csrf': claimBody.csrf },
      body: JSON.stringify({ content: 'frac: 1/3 + 1/6', idempotency_key: 'ws-idem-1' }),
    });
    assert.equal(wsDup.status, 200);
    assert.equal((await wsDup.json()).duplicate, true);
    const wsSearch = await fetch(`${srv.base}/api/workspace/search?q=1%2F2`, { headers: { cookie: cookiePair } });
    assert.equal(wsSearch.status, 200);
    assert.equal((await wsSearch.json()).results.length, 1);
    const wsDel = await fetch(`${srv.base}/api/workspace/chats/chat_tombstoneTest01/delete`, {
      method: 'POST',
      headers: { cookie: cookiePair, 'content-type': 'application/json', origin: previewOrigin, 'x-csrf': claimBody.csrf },
      body: '{}',
    });
    assert.equal(wsDel.status, 200);
    // Tombstone blocks resurrection with the same ID
    const wsResurrect = await fetch(`${srv.base}/api/workspace/chats`, {
      method: 'POST',
      headers: { cookie: cookiePair, 'content-type': 'application/json', origin: previewOrigin, 'x-csrf': claimBody.csrf },
      body: JSON.stringify({ id: 'chat_tombstoneTest01', title: 'Resurrected' }),
    });
    assert.equal(wsResurrect.status, 409);

    // 6. Owner session works, CSRF is enforced, and API key grants scoped MCP access
    const overview = await fetch(`${srv.base}/api/owner/overview`, {
      headers: { cookie: cookiePair },
    });
    assert.equal(overview.status, 200);
    assert.equal((await overview.json()).mcp_url, `${previewOrigin}/mcp`);

    // Missing CSRF header is rejected
    assert.equal((await fetch(`${srv.base}/api/owner/identities`, {
      method: 'POST',
      headers: { cookie: cookiePair, 'content-type': 'application/json', origin: previewOrigin },
      body: JSON.stringify({ name: 'test-reader', role: 'reader' }),
    })).status, 403);

    // Creating a reader API key with valid CSRF succeeds
    const idRes = await fetch(`${srv.base}/api/owner/identities`, {
      method: 'POST',
      headers: {
        cookie: cookiePair,
        'content-type': 'application/json',
        origin: previewOrigin,
        'x-csrf': claimBody.csrf,
      },
      body: JSON.stringify({ name: 'test-reader', role: 'reader' }),
    });
    assert.equal(idRes.status, 200);
    const { token } = await idRes.json();
    assert.match(token, /^uaw_/);

    // /mcp ignores cookies and requires Bearer credentials
    assert.equal((await fetch(`${srv.base}/mcp`, {
      method: 'POST',
      headers: { cookie: cookiePair, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    })).status, 401);

    const mcpRes = await fetch(`${srv.base}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(mcpRes.status, 200);
    const mcpJson = await mcpRes.json();
    assert.ok(Array.isArray(mcpJson.result?.tools));
    assert.ok(mcpJson.result.tools.some((t) => t.name === 'status'));

    // 7. Logout + login works with the claimed stretched key
    const logoutRes = await fetch(`${srv.base}/api/auth/logout`, {
      method: 'POST',
      headers: { cookie: cookiePair, 'content-type': 'application/json', origin: previewOrigin, 'x-csrf': claimBody.csrf },
      body: '{}',
    });
    assert.equal(logoutRes.status, 200);

    const loginRes = await fetch(`${srv.base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: previewOrigin },
      body: JSON.stringify({ key }),
    });
    assert.equal(loginRes.status, 200);
    assert.match(loginRes.headers.get('set-cookie') || '', /^__Host-uaw=/);

    // Logs must never leak secret values
    assert.equal(srv.stdout().includes(key), false);
    assert.equal(srv.stdout().includes(token), false);
  } finally {
    await srv.stop();
  }
});

test('INITIAL_CLAIM_CODE disables inline dev bootstrap and requires the exact configured code', async () => {
  const claimCode = crypto.randomBytes(24).toString('base64url');
  const srv = await startDevServer({ INITIAL_CLAIM_CODE: claimCode, PUBLIC_ORIGIN: 'https://link.example.run.app' });
  try {
    assert.equal((await fetch(`${srv.base}/__dev/setup.js`)).status, 404);
    assert.equal((await fetch(`${srv.base}/__dev/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://link.example.run.app' },
      body: JSON.stringify({ key: 'a'.repeat(64) }),
    })).status, 404);

    const homeHtml = await (await fetch(`${srv.base}/`)).text();
    assert.equal(homeHtml.includes('/__dev/setup.js'), false);

    // Configured code works through the real worker endpoint
    const res = await fetch(`${srv.base}/api/auth/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://link.example.run.app' },
      body: JSON.stringify({ code: claimCode, key: 'b'.repeat(64) }),
    });
    assert.equal(res.status, 200);
    assert.equal(srv.stdout().includes(claimCode), false);
  } finally {
    await srv.stop();
  }
});
