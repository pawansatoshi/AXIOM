import crypto from 'node:crypto';
import http from 'node:http';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Miniflare } from 'miniflare';
import { buildGateway } from './scripts/build.mjs';
import { AdapterError, createProdMcpAdapter } from './dev/mcp-adapter.mjs';
import { runHoldoutBenchmark, runLocalIntel } from './dev/local-intel.mjs';
import { createDevStore, initDevStore } from './dev/conversations.mjs';
import { providerStatuses, selectProvider } from './dev/provider-router.mjs';

const root = new URL('.', import.meta.url);
const scriptUrl = new URL('./dist/gateway.js', root);
const DEV_OWNER_ID = 'owner';
const prodMcp = createProdMcpAdapter({
  url: process.env.AXIOM_PROD_MCP_URL,
  token: process.env.AXIOM_PROD_MCP_TOKEN,
  allowLoopback: process.env.DEV_MCP_ALLOW_LOOPBACK === 'true',
});

// Avoid colliding with the container reverse proxy when PORT=8080 is present in the shell.
const rawPort = process.env.DEV_PORT || process.env.PORT;
const PORT =
  rawPort && rawPort !== '8080' ? Number(rawPort) : 3000;
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  throw new Error(`Invalid server port: ${rawPort}`);
}
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_ORIGIN = (
  process.env.PUBLIC_ORIGIN ||
  process.env.APP_URL ||
  `http://localhost:${PORT}`
).replace(/\/$/, '');

const hasExplicitMasterKey = Boolean(process.env.MASTER_KEY);
const MASTER_KEY =
  process.env.MASTER_KEY || crypto.randomBytes(32).toString('base64url');
const hasExplicitClaimCode = Boolean(process.env.INITIAL_CLAIM_CODE);
const claimCode =
  process.env.INITIAL_CLAIM_CODE || crypto.randomBytes(32).toString('base64url');

// Only persist D1 across restarts when MASTER_KEY is provided via env (so encrypted secrets
// remain decryptable without writing MASTER_KEY to any local file).
const persistD1 =
  process.env.PERSIST_DEV_DB === 'true' ||
  (process.env.PERSIST_DEV_DB !== 'false' && hasExplicitMasterKey);
const d1PersistDir = fileURLToPath(new URL('./.wrangler/state/dev-d1', root));
if (persistD1) {
  mkdirSync(d1PersistDir, { recursive: true });
}

if (!existsSync(scriptUrl)) {
  const bytes = await buildGateway();
  console.log('gateway bundle with engine:', bytes, 'bytes');
}

const bindings = {
  MASTER_KEY,
  PUBLIC_ORIGIN,
  ENVIRONMENT: process.env.ENVIRONMENT || 'development',
  ...(process.env.GOOGLE_CLOUD_PROJECT
    ? { GOOGLE_CLOUD_PROJECT: process.env.GOOGLE_CLOUD_PROJECT }
    : {}),
  ...(process.env.CI_REPOSITORY
    ? { CI_REPOSITORY: process.env.CI_REPOSITORY }
    : {}),
  ...(process.env.CI_OWNER_ID ? { CI_OWNER_ID: process.env.CI_OWNER_ID } : {}),
  ...(process.env.BUILD ? { BUILD: process.env.BUILD } : {}),
  ...(process.env.GEMINI_API_KEY ? { GEMINI_API_KEY: process.env.GEMINI_API_KEY } : {}),
  ...(process.env.GROQ_API_KEY ? { GROQ_API_KEY: process.env.GROQ_API_KEY } : {}),
  ...(process.env.OPENROUTER_API_KEY ? { OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY } : {}),
  ...(process.env.AXIOM_PROD_MCP_URL ? { AXIOM_PROD_MCP_URL: process.env.AXIOM_PROD_MCP_URL } : {}),
  ...(process.env.AXIOM_PROD_MCP_TOKEN ? { AXIOM_PROD_MCP_TOKEN: process.env.AXIOM_PROD_MCP_TOKEN } : {}),
};

const mf = new Miniflare({
  modules: true,
  scriptPath: fileURLToPath(scriptUrl),
  compatibilityDate: '2026-07-01',
  d1Databases: ['DB'],
  ...(persistD1 ? { d1Persist: d1PersistDir } : {}),
  bindings,
});

const db = await mf.getD1Database('DB');

const existingSettings = await db
  .prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='settings'",
  )
  .first();

if (!existingSettings) {
  const migrationSql = ['0001_init', '0002_providers', '0003_workspace', '0004_platform']
    .map((name) =>
      readFileSync(new URL(`./gateway/migrations/${name}.sql`, root), 'utf8'),
    )
    .join('\n')
    .replace(/^--.*$/gm, '')
    .split(/;\s*\n(?!SELECT)/)
    .map((stmt) => stmt.trim().replace(/;$/, ''))
    .filter(Boolean);

  for (const stmt of migrationSql) {
    await db.prepare(stmt).run();
  }
} else {
  const hasPlatform = await db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='mcp_hub_tokens'")
    .first();
  if (!hasPlatform) {
    const additiveSql = ['0003_workspace', '0004_platform']
      .map((name) => readFileSync(new URL(`./gateway/migrations/${name}.sql`, root), 'utf8'))
      .join('\n')
      .replace(/^--.*$/gm, '')
      .split(/;\s*\n(?!SELECT)/)
      .map((stmt) => stmt.trim().replace(/;$/, ''))
      .filter(Boolean);
    for (const stmt of additiveSql) await db.prepare(stmt).run();
  }
}

await initDevStore(db);
const devStore = createDevStore(db);

async function isClaimed() {
  const row = await db
    .prepare("SELECT key FROM settings WHERE key='owner_hash'")
    .first();
  return Boolean(row);
}

if (!(await isClaimed())) {
  const claimHash = crypto.createHash('sha256').update(claimCode).digest('hex');
  await db
    .prepare(
      'INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value=?2, updated_at=?3',
    )
    .bind(
      'claim',
      JSON.stringify({ hash: claimHash, expires: Date.now() + 7 * 86400000 }),
      Date.now(),
    )
    .run();
}

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
]);

const RESPONSE_SKIP = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'content-encoding',
  'mf-content-encoding',
  'content-length',
  'x-frame-options',
]);

const KEY_HEX = /^[0-9a-f]{64}$/;

// Isolated first-run setup UI for unclaimed AI Studio dev previews (never used when
// INITIAL_CLAIM_CODE is configured or after an owner passphrase has been claimed).
const DEV_SETUP_JS = `'use strict';
(async function () {
  var root = document.getElementById('app');
  if (!root) return;
  function el(tag, attrs, kids) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k.startsWith('on')) node.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] === true) node.setAttribute(k, '');
      else if (attrs[k] !== false && attrs[k] != null) node.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (child) {
      if (child != null && child !== false) node.append(child);
    });
    return node;
  }
  async function stretch(pass, state) {
    var enc = new TextEncoder();
    var k = await crypto.subtle.importKey('raw', enc.encode(pass.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
    var b = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(state.salt), iterations: state.iterations }, k, 256);
    return Array.from(new Uint8Array(b)).map(function (x) { return x.toString(16).padStart(2, '0'); }).join('');
  }
  var stateRes = await fetch('/api/auth/state', { credentials: 'same-origin' });
  if (!stateRes.ok) return;
  var state = await stateRes.json();
  if (state.claimed) return;
  // Wait for the main bundle to mount its initial message before replacing with the setup form.
  await new Promise(function (r) { setTimeout(r, 0); });
  var p = el('input', { type: 'password', id: 'dev-p', autocomplete: 'new-password', required: true, minlength: 12 });
  var p2 = el('input', { type: 'password', id: 'dev-p2', autocomplete: 'new-password', required: true, minlength: 12 });
  var err = el('p', { class: 'err', role: 'alert' });
  var btn = el('button', { type: 'submit' }, ['Create owner login']);
  var form = el('form', {
    onsubmit: async function (ev) {
      ev.preventDefault();
      err.textContent = '';
      if (p.value.length < 12) { err.textContent = 'Use a passphrase of at least 12 characters.'; return; }
      if (p.value !== p2.value) { err.textContent = 'The two passphrases are different.'; return; }
      btn.disabled = true;
      btn.textContent = 'Setting up…';
      try {
        var key = await stretch(p.value, state);
        var res = await fetch('/__dev/claim', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ key: key })
        });
        var data = await res.json().catch(function () { return {}; });
        if (!res.ok) throw new Error(data.message || 'Setup failed (HTTP ' + res.status + ')');
        location.replace('/');
      } catch (e) {
        err.textContent = e.message || 'Setup failed';
        btn.disabled = false;
        btn.textContent = 'Create owner login';
      }
    }
  }, [
    el('label', { class: 'field', for: 'dev-p' }, [el('span', {}, ['Passphrase (min 12 characters)']), p]),
    el('label', { class: 'field', for: 'dev-p2' }, [el('span', {}, ['Repeat passphrase']), p2]),
    err,
    el('div', { class: 'row' }, [btn])
  ]);
  root.replaceChildren(
    el('h1', {}, ['Set up your workspace']),
    el('section', { class: 'card' }, [
      el('p', {}, ['Create your owner passphrase for this isolated development preview. It is stretched in your browser before leaving your device.']),
      el('p', { class: 'soft' }, ['Running on local Miniflare and D1 with development-only keys. Production Cloudflare settings and credentials are untouched.']),
      form
    ])
  );
})();
`;

function readBody(req, maxBytes = 2_500_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function firstHeader(value) {
  if (!value) return '';
  return String(Array.isArray(value) ? value[0] : value)
    .split(',')[0]
    .trim();
}

function getRequestContext(req) {
  const fwdProto =
    firstHeader(req.headers['x-forwarded-proto']) ||
    (req.socket.encrypted ? 'https' : 'http');
  const fwdHost =
    firstHeader(req.headers['x-forwarded-host']) ||
    firstHeader(req.headers.host);
  const externalOrigin = fwdHost ? `${fwdProto}://${fwdHost}` : '';
  const clientIp =
    firstHeader(req.headers['cf-connecting-ip']) ||
    firstHeader(req.headers['x-forwarded-for']) ||
    req.socket.remoteAddress ||
    'local';
  return { fwdProto, fwdHost, externalOrigin, clientIp, isHttps: fwdProto === 'https' };
}

function isSameOrigin(req, ctx) {
  const origin = firstHeader(req.headers.origin);
  if (!origin) return false;
  return origin === PUBLIC_ORIGIN || (ctx.externalOrigin && origin === ctx.externalOrigin);
}

function adaptSetCookie(cookie, isHttps) {
  if (!isHttps) return cookie;
  let updated = cookie.replace(/;\s*SameSite=Lax/gi, '; SameSite=None');
  if (!/;\s*SameSite=/i.test(updated)) updated += '; SameSite=None';
  if (!/;\s*Secure\b/i.test(updated)) updated += '; Secure';
  if (!/;\s*Partitioned\b/i.test(updated)) updated += '; Partitioned';
  return updated;
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v);
  res.setHeader('content-length', String(body.length));
  res.end(body);
}

function sendWorkerResponse(res, workerRes, method, isHttps, transformHtml) {
  return (async () => {
    const contentType = workerRes.headers.get('content-type') || '';
    const isSse = method !== 'HEAD' && contentType.includes('text/event-stream') && workerRes.body;

    res.statusCode = workerRes.status;
    for (const [key, value] of workerRes.headers.entries()) {
      const lower = key.toLowerCase();
      if (lower === 'set-cookie' || RESPONSE_SKIP.has(lower)) continue;
      if (lower === 'content-security-policy') {
        const relaxed = value
          .replace(/frame-ancestors\s+'none'\s*;?\s*/gi, '')
          .trim()
          .replace(/;\s*$/, '');
        if (relaxed) res.setHeader(key, relaxed);
        continue;
      }
      res.setHeader(key, value);
    }

    const setCookies =
      typeof workerRes.headers.getSetCookie === 'function'
        ? workerRes.headers.getSetCookie()
        : [];
    if (setCookies.length > 0) {
      res.setHeader(
        'set-cookie',
        setCookies.map((c) => adaptSetCookie(c, isHttps)),
      );
    }

    // Pipe Server-Sent Events live without buffering the entire response in memory.
    if (isSse) {
      res.setHeader('cache-control', 'no-store');
      res.setHeader('x-accel-buffering', 'no');
      res.setHeader('connection', 'keep-alive');
      if (typeof res.flushHeaders === 'function') res.flushHeaders();
      const reader = workerRes.body.getReader();
      let clientClosed = false;
      res.on('close', () => {
        clientClosed = true;
        try { reader.cancel(); } catch {}
      });
      try {
        while (!clientClosed) {
          const { done, value } = await reader.read();
          if (done || clientClosed) break;
          if (value && value.byteLength > 0) res.write(Buffer.from(value));
        }
      } catch {
        /* client disconnected or upstream aborted */
      } finally {
        if (!res.writableEnded) res.end();
      }
      return;
    }

    let outBody =
      method === 'HEAD' ? null : Buffer.from(await workerRes.arrayBuffer());
    if (outBody && transformHtml && contentType.includes('text/html')) {
      outBody = Buffer.from(transformHtml(outBody.toString('utf8')), 'utf8');
    }

    if (outBody !== null) {
      res.setHeader('content-length', String(outBody.length));
      res.end(outBody);
    } else {
      res.end();
    }
  })();
}

async function verifyOwnerSession(req, ctx, requireCsrf) {
  const cookie = req.headers.cookie || '';
  if (!cookie) return { ok: false, status: 401, message: 'Please sign in' };
  const stateRes = await mf.dispatchFetch(
    new URL('/api/auth/state', PUBLIC_ORIGIN).toString(),
    { method: 'GET', headers: { cookie, 'cf-connecting-ip': ctx.clientIp } },
  );
  if (!stateRes.ok) return { ok: false, status: 401, message: 'Please sign in' };
  const state = await stateRes.json();
  if (!state.signed_in || !state.csrf) return { ok: false, status: 401, message: 'Please sign in' };
  if (requireCsrf) {
    const provided = firstHeader(req.headers['x-csrf']);
    const a = Buffer.from(provided, 'utf8');
    const b = Buffer.from(String(state.csrf), 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { ok: false, status: 403, message: 'Security check failed. Reload the page.' };
    }
  }
  return { ok: true, csrf: state.csrf };
}

const server = http.createServer(async (req, res) => {
  try {
    const method = req.method || 'GET';
    const rawUrl = req.url || '/';
    const targetUrl = new URL(rawUrl, PUBLIC_ORIGIN);
    const pathname = targetUrl.pathname;
    const ctx = getRequestContext(req);
    const claimed = await isClaimed();
    const devBootstrapEnabled = !hasExplicitClaimCode && !claimed;

    // Isolated first-run owner setup helper (locked permanently once claimed or when
    // INITIAL_CLAIM_CODE is configured).
    if (pathname === '/__dev/setup.js') {
      if (method !== 'GET' && method !== 'HEAD') {
        return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      }
      if (!devBootstrapEnabled) {
        return sendJson(res, 404, { ok: false, error: 'not_found' });
      }
      const body = method === 'HEAD' ? Buffer.alloc(0) : Buffer.from(DEV_SETUP_JS, 'utf8');
      res.statusCode = 200;
      res.setHeader('content-type', 'text/javascript; charset=utf-8');
      res.setHeader('cache-control', 'no-store');
      res.setHeader('x-content-type-options', 'nosniff');
      res.setHeader('content-length', String(body.length));
      res.end(body);
      return;
    }

    if (pathname === '/__dev/claim') {
      if (method !== 'POST') {
        return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      }
      if (!devBootstrapEnabled) {
        return sendJson(res, 404, { ok: false, error: 'not_found' });
      }
      const contentType = firstHeader(req.headers['content-type']).toLowerCase();
      if (!contentType.startsWith('application/json') || !isSameOrigin(req, ctx)) {
        return sendJson(res, 403, { ok: false, error: 'forbidden', message: 'Not allowed' });
      }
      let parsed;
      try {
        const raw = await readBody(req, 2000);
        parsed = JSON.parse(raw.toString('utf8'));
      } catch {
        return sendJson(res, 400, { ok: false, error: 'invalid_json', message: 'Invalid request body' });
      }
      if (!parsed || typeof parsed.key !== 'string' || !KEY_HEX.test(parsed.key)) {
        return sendJson(res, 400, { ok: false, error: 'invalid_key', message: 'Invalid stretched passphrase key' });
      }
      const workerRes = await mf.dispatchFetch(
        new URL('/api/auth/claim', PUBLIC_ORIGIN).toString(),
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: PUBLIC_ORIGIN,
            'cf-connecting-ip': ctx.clientIp,
          },
          body: JSON.stringify({ code: claimCode, key: parsed.key }),
          redirect: 'manual',
        },
      );
      await sendWorkerResponse(res, workerRes, method, ctx.isHttps);
      return;
    }

    // Isolated dev MCP and intel endpoints remain available; UI is now served directly by the real AXIOM app.
    if (pathname === '/__dev/intel') {
      if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      const contentType = firstHeader(req.headers['content-type']).toLowerCase();
      if (!contentType.startsWith('application/json') || !isSameOrigin(req, ctx)) {
        return sendJson(res, 403, { ok: false, error: 'forbidden', message: 'Not allowed' });
      }
      const auth = await verifyOwnerSession(req, ctx, true);
      if (!auth.ok) return sendJson(res, auth.status, { ok: false, error: auth.status === 401 ? 'unauthorized' : 'csrf', message: auth.message });
      let parsed;
      try {
        parsed = JSON.parse((await readBody(req, 8000)).toString('utf8'));
      } catch {
        return sendJson(res, 400, { ok: false, error: 'invalid_json', message: 'Invalid JSON body' });
      }
      return sendJson(res, 200, runLocalIntel(parsed?.query));
    }

    if (pathname === '/__dev/mcp/status') {
      if (method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      const auth = await verifyOwnerSession(req, ctx, false);
      if (!auth.ok) return sendJson(res, auth.status, { ok: false, error: 'unauthorized', message: auth.message });
      return sendJson(res, 200, prodMcp.status());
    }

    if (pathname === '/__dev/mcp/tools') {
      if (method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      const auth = await verifyOwnerSession(req, ctx, false);
      if (!auth.ok) return sendJson(res, auth.status, { ok: false, error: 'unauthorized', message: auth.message });
      try {
        return sendJson(res, 200, await prodMcp.listTools());
      } catch (err) {
        const status = err instanceof AdapterError ? err.status : 502;
        const code = err instanceof AdapterError ? err.code : 'mcp_error';
        return sendJson(res, status, { ok: false, error: code, message: err instanceof Error ? err.message : 'MCP failed' });
      }
    }

    if (pathname === '/__dev/mcp/call') {
      if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      const contentType = firstHeader(req.headers['content-type']).toLowerCase();
      if (!contentType.startsWith('application/json') || !isSameOrigin(req, ctx)) {
        return sendJson(res, 403, { ok: false, error: 'forbidden', message: 'Not allowed' });
      }
      const auth = await verifyOwnerSession(req, ctx, true);
      if (!auth.ok) return sendJson(res, auth.status, { ok: false, error: auth.status === 401 ? 'unauthorized' : 'csrf', message: auth.message });
      let parsed;
      try {
        parsed = JSON.parse((await readBody(req, 32_000)).toString('utf8'));
      } catch {
        return sendJson(res, 400, { ok: false, error: 'invalid_json', message: 'Invalid JSON body' });
      }
      try {
        const result = parsed?.confirm === true
          ? await prodMcp.callAuthorizedTool(parsed?.name, parsed?.arguments ?? {}, { confirm: true })
          : await prodMcp.callReadOnlyTool(parsed?.name, parsed?.arguments ?? {});
        return sendJson(res, 200, { ok: true, result });
      } catch (err) {
        const status = err instanceof AdapterError ? err.status : 502;
        const code = err instanceof AdapterError ? err.code : 'mcp_error';
        return sendJson(res, status, { ok: false, error: code, message: err instanceof Error ? err.message : 'MCP failed' });
      }
    }

    if (pathname === '/__dev/benchmark') {
      if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      const contentType = firstHeader(req.headers['content-type']).toLowerCase();
      if (!contentType.startsWith('application/json') || !isSameOrigin(req, ctx)) {
        return sendJson(res, 403, { ok: false, error: 'forbidden', message: 'Not allowed' });
      }
      const auth = await verifyOwnerSession(req, ctx, true);
      if (!auth.ok) return sendJson(res, auth.status, { ok: false, error: auth.status === 401 ? 'unauthorized' : 'csrf', message: auth.message });
      return sendJson(res, 200, runHoldoutBenchmark());
    }

    if (pathname === '/__dev/providers') {
      if (method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      const auth = await verifyOwnerSession(req, ctx, false);
      if (!auth.ok) return sendJson(res, auth.status, { ok: false, error: 'unauthorized', message: auth.message });
      return sendJson(res, 200, { providers: providerStatuses() });
    }

    if (pathname === '/__dev/providers/route') {
      if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      const contentType = firstHeader(req.headers['content-type']).toLowerCase();
      if (!contentType.startsWith('application/json') || !isSameOrigin(req, ctx)) {
        return sendJson(res, 403, { ok: false, error: 'forbidden', message: 'Not allowed' });
      }
      const auth = await verifyOwnerSession(req, ctx, true);
      if (!auth.ok) return sendJson(res, auth.status, { ok: false, error: auth.status === 401 ? 'unauthorized' : 'csrf', message: auth.message });
      let parsed;
      try { parsed = JSON.parse((await readBody(req, 4000)).toString('utf8')); } catch { return sendJson(res, 400, { ok: false, error: 'invalid_json' }); }
      return sendJson(res, 200, selectProvider({
        taskKind: typeof parsed?.task_kind === 'string' ? parsed.task_kind : 'chat',
        privacy: parsed?.privacy === 'public' ? 'public' : 'confidential',
        preferProvider: typeof parsed?.prefer_provider === 'string' ? parsed.prefer_provider : null,
      }));
    }

    if (pathname === '/__dev/search') {
      if (method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      const auth = await verifyOwnerSession(req, ctx, false);
      if (!auth.ok) return sendJson(res, auth.status, { ok: false, error: 'unauthorized', message: auth.message });
      const q = targetUrl.searchParams.get('q') || '';
      const fromParam = targetUrl.searchParams.get('from');
      const toParam = targetUrl.searchParams.get('to');
      const fromMs = fromParam ? Date.parse(fromParam) : null;
      const toMs = toParam ? Date.parse(toParam) : null;
      return sendJson(res, 200, await devStore.searchConversations(DEV_OWNER_ID, {
        query: q,
        fromMs: Number.isFinite(fromMs) ? fromMs : null,
        toMs: Number.isFinite(toMs) ? toMs : null,
        limit: Number(targetUrl.searchParams.get('limit')) || 25,
      }));
    }

    if (pathname === '/__dev/chats') {
      if (method === 'GET') {
        const auth = await verifyOwnerSession(req, ctx, false);
        if (!auth.ok) return sendJson(res, auth.status, { ok: false, error: 'unauthorized', message: auth.message });
        return sendJson(res, 200, await devStore.listConversations(DEV_OWNER_ID, {
          archived: targetUrl.searchParams.get('archived') === '1',
          limit: Number(targetUrl.searchParams.get('limit')) || 50,
          offset: Number(targetUrl.searchParams.get('offset')) || 0,
        }));
      }
      if (method === 'POST') {
        const contentType = firstHeader(req.headers['content-type']).toLowerCase();
        if (!contentType.startsWith('application/json') || !isSameOrigin(req, ctx)) {
          return sendJson(res, 403, { ok: false, error: 'forbidden', message: 'Not allowed' });
        }
        const auth = await verifyOwnerSession(req, ctx, true);
        if (!auth.ok) return sendJson(res, auth.status, { ok: false, error: auth.status === 401 ? 'unauthorized' : 'csrf', message: auth.message });
        let parsed = {};
        try { parsed = JSON.parse((await readBody(req, 4000)).toString('utf8') || '{}'); } catch { return sendJson(res, 400, { ok: false, error: 'invalid_json' }); }
        return sendJson(res, 201, await devStore.createConversation(DEV_OWNER_ID, {
          title: parsed?.title,
          project: parsed?.project,
        }));
      }
      return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
    }

    const chatMatch = /^\/__dev\/chats\/(chat_[a-f0-9]{20})(?:\/(messages|rename|archive|delete|export))?$/.exec(pathname);
    if (chatMatch) {
      const [, chatId, action] = chatMatch;
      if (!action && method === 'GET') {
        const auth = await verifyOwnerSession(req, ctx, false);
        if (!auth.ok) return sendJson(res, auth.status, { ok: false, error: 'unauthorized', message: auth.message });
        const conv = await devStore.getConversation(DEV_OWNER_ID, chatId);
        return conv ? sendJson(res, 200, conv) : sendJson(res, 404, { ok: false, error: 'not_found' });
      }
      if (action === 'export' && method === 'GET') {
        const auth = await verifyOwnerSession(req, ctx, false);
        if (!auth.ok) return sendJson(res, auth.status, { ok: false, error: 'unauthorized', message: auth.message });
        const exp = await devStore.exportConversation(DEV_OWNER_ID, chatId);
        return exp ? sendJson(res, 200, exp) : sendJson(res, 404, { ok: false, error: 'not_found' });
      }
      if (method !== 'POST' || !action) return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      const contentType = firstHeader(req.headers['content-type']).toLowerCase();
      if (!contentType.startsWith('application/json') || !isSameOrigin(req, ctx)) {
        return sendJson(res, 403, { ok: false, error: 'forbidden', message: 'Not allowed' });
      }
      const auth = await verifyOwnerSession(req, ctx, true);
      if (!auth.ok) return sendJson(res, auth.status, { ok: false, error: auth.status === 401 ? 'unauthorized' : 'csrf', message: auth.message });
      let parsed = {};
      try { parsed = JSON.parse((await readBody(req, 32_000)).toString('utf8') || '{}'); } catch { return sendJson(res, 400, { ok: false, error: 'invalid_json' }); }
      try {
        if (action === 'messages') {
          const text = String(parsed?.content || '').trim();
          if (!text) return sendJson(res, 400, { ok: false, error: 'invalid_arguments', message: 'Message cannot be empty' });
          const userMsg = await devStore.appendMessage(DEV_OWNER_ID, chatId, {
            role: 'user',
            content: text,
            kind: 'chat',
            source: 'user',
            idempotencyKey: typeof parsed?.idempotency_key === 'string' ? parsed.idempotency_key.slice(0, 100) : null,
          });
          if (!userMsg) return sendJson(res, 404, { ok: false, error: 'not_found' });
          const intel = runLocalIntel(text);
          const assistantMsg = await devStore.appendMessage(DEV_OWNER_ID, chatId, {
            role: 'assistant',
            content: intel.answer,
            kind: intel.kind,
            source: intel.source,
          });
          return sendJson(res, 201, { user: userMsg, assistant: assistantMsg, intel });
        }
        if (action === 'rename') {
          const updated = await devStore.renameConversation(DEV_OWNER_ID, chatId, parsed?.title);
          return updated ? sendJson(res, 200, updated) : sendJson(res, 404, { ok: false, error: 'not_found' });
        }
        if (action === 'archive') {
          const updated = await devStore.setArchived(DEV_OWNER_ID, chatId, Boolean(parsed?.archived));
          return updated ? sendJson(res, 200, updated) : sendJson(res, 404, { ok: false, error: 'not_found' });
        }
        if (action === 'delete') {
          const deleted = await devStore.deleteConversation(DEV_OWNER_ID, chatId);
          return deleted ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { ok: false, error: 'not_found' });
        }
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: 'invalid_arguments', message: err instanceof Error ? err.message : 'Request failed' });
      }
    }

    if (pathname === '/__dev/memories' || pathname === '/__dev/memories/delete') {
      if (pathname === '/__dev/memories' && method === 'GET') {
        const auth = await verifyOwnerSession(req, ctx, false);
        if (!auth.ok) return sendJson(res, auth.status, { ok: false, error: 'unauthorized', message: auth.message });
        return sendJson(res, 200, { memories: await devStore.listMemories(DEV_OWNER_ID) });
      }
      if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      const contentType = firstHeader(req.headers['content-type']).toLowerCase();
      if (!contentType.startsWith('application/json') || !isSameOrigin(req, ctx)) {
        return sendJson(res, 403, { ok: false, error: 'forbidden', message: 'Not allowed' });
      }
      const auth = await verifyOwnerSession(req, ctx, true);
      if (!auth.ok) return sendJson(res, auth.status, { ok: false, error: auth.status === 401 ? 'unauthorized' : 'csrf', message: auth.message });
      let parsed = {};
      try { parsed = JSON.parse((await readBody(req, 24_000)).toString('utf8') || '{}'); } catch { return sendJson(res, 400, { ok: false, error: 'invalid_json' }); }
      try {
        if (pathname.endsWith('/delete')) {
          return sendJson(res, 200, { ok: await devStore.deleteMemory(DEV_OWNER_ID, String(parsed?.key || '')) });
        }
        return sendJson(res, 200, await devStore.saveMemory(DEV_OWNER_ID, {
          key: parsed?.key,
          value: parsed?.value,
          category: parsed?.category,
        }));
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: 'invalid_arguments', message: err instanceof Error ? err.message : 'Request failed' });
      }
    }

    if (pathname === '/__dev/lessons') {
      if (method === 'GET') {
        const auth = await verifyOwnerSession(req, ctx, false);
        if (!auth.ok) return sendJson(res, auth.status, { ok: false, error: 'unauthorized', message: auth.message });
        return sendJson(res, 200, { lessons: await devStore.listLessons(DEV_OWNER_ID) });
      }
      if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      const contentType = firstHeader(req.headers['content-type']).toLowerCase();
      if (!contentType.startsWith('application/json') || !isSameOrigin(req, ctx)) {
        return sendJson(res, 403, { ok: false, error: 'forbidden', message: 'Not allowed' });
      }
      const auth = await verifyOwnerSession(req, ctx, true);
      if (!auth.ok) return sendJson(res, auth.status, { ok: false, error: auth.status === 401 ? 'unauthorized' : 'csrf', message: auth.message });
      let parsed = {};
      try { parsed = JSON.parse((await readBody(req, 12_000)).toString('utf8') || '{}'); } catch { return sendJson(res, 400, { ok: false, error: 'invalid_json' }); }
      try {
        return sendJson(res, 201, await devStore.recordLesson(DEV_OWNER_ID, {
          title: parsed?.title,
          rootCause: parsed?.root_cause,
          fix: parsed?.fix,
          verified: Boolean(parsed?.verified),
        }));
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: 'invalid_arguments', message: err instanceof Error ? err.message : 'Request failed' });
      }
    }

    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (value === undefined) continue;
      const lower = key.toLowerCase();
      if (HOP_BY_HOP.has(lower)) continue;
      if (Array.isArray(value)) {
        for (const item of value) headers.append(lower, item);
      } else {
        headers.set(lower, value);
      }
    }

    if (ctx.externalOrigin && req.headers.origin) {
      if (req.headers.origin === ctx.externalOrigin) {
        headers.set('origin', PUBLIC_ORIGIN);
      }
    }
    if (!headers.has('cf-connecting-ip')) {
      headers.set('cf-connecting-ip', ctx.clientIp);
    }

    const hasBody = method !== 'GET' && method !== 'HEAD';
    const body = hasBody ? await readBody(req) : undefined;

    const workerRes = await mf.dispatchFetch(targetUrl.toString(), {
      method,
      headers,
      body: hasBody && body && body.length > 0 ? body : undefined,
      redirect: 'manual',
    });

    const injectSetup =
      devBootstrapEnabled &&
      method === 'GET' &&
      (pathname === '/' || pathname === '/setup');

    const scriptToInject = injectSetup
      ? '<script src="/__dev/setup.js"></script>'
      : '';

    await sendWorkerResponse(
      res,
      workerRes,
      method,
      ctx.isHttps,
      scriptToInject
        ? (html) => html.replace('</body>', `${scriptToInject}</body>`)
        : undefined,
    );
  } catch (err) {
    console.error('[server]', err instanceof Error ? err.message : err);
    if (!res.headersSent) {
      sendJson(res, 502, { ok: false, error: 'gateway_error' });
    } else {
      res.end();
    }
  }
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  server.close();
  await mf.dispose().catch(() => {});
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(PORT, HOST, () => {
  console.log(`AXIOM dev gateway listening on http://${HOST}:${PORT}`);
  console.log(`Public origin: ${PUBLIC_ORIGIN}`);
  console.log(`D1 storage: ${persistD1 ? 'persistent (.wrangler/state/dev-d1)' : 'in-memory (isolated)'}`);
  console.log(`Secrets: ${hasExplicitMasterKey ? 'MASTER_KEY from env' : 'fresh in-memory dev MASTER_KEY'}`);
  console.log(
    hasExplicitClaimCode
      ? 'Owner setup: link-based claim enabled via INITIAL_CLAIM_CODE'
      : 'Owner setup: first-run inline preview setup active until claimed',
  );
  const mcpInfo = prodMcp.status();
  console.log(`Production MCP: ${mcpInfo.configured ? `configured (${mcpInfo.mode}, ${mcpInfo.allowed_tool_count} read-only tools)` : 'standalone-local (no token in env)'}`);
});
