// Live checks against the deployed gateway, run by GitHub Actions with its keyless identity.
// staging: a throwaway instance, taken through the full owner setup, OAuth and MCP with real SDK clients.
// production: read-only checks, plus the engine once it is connected.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import * as v1 from '@modelcontextprotocol/sdk/client/index.js';
import * as v1http from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import * as v2 from '@modelcontextprotocol/client';

const STAGING = 'https://uaiw-staging.pawansatoshi.workers.dev';
const PROD = 'https://uaiw.pawansatoshi.workers.dev';
let failed = 0;
const step = async (name, fn) => { const t = Date.now(); try { const d = await fn(); console.log(`PASS ${name} (${Date.now() - t} ms)${d ? ' ' + JSON.stringify(d) : ''}`); return d; } catch (e) { failed++; console.log(`FAIL ${name}: ${e.message}`); } };
const oidc = async (aud) => (await (await fetch(`${process.env.ACTIONS_ID_TOKEN_REQUEST_URL}&audience=${encodeURIComponent(aud)}`, { headers: { authorization: `bearer ${process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` } })).json()).value;
const post = (url, body, headers = {}) => fetch(url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

/** Runs Anthropic's own client with an empty home folder. It needs no Claude account to connect to a server. */
async function claudeCode(url, token) {
  const home = mkdtempSync(join(tmpdir(), 'claude-')), env = { PATH: process.env.PATH, HOME: home, DISABLE_AUTOUPDATER: '1' };
  const run = async (...a) => (await promisify(execFile)('npx', ['-y', '@anthropic-ai/claude-code@latest', ...a], { env, cwd: home, timeout: 120000 })).stdout;
  const version = await run('--version');
  await run('mcp', 'add', '--scope', 'user', '--transport', 'http', 'axiom', url, '--header', `Authorization: Bearer ${token}`);
  return version + await run('mcp', 'list');
}

/** Google's free command-line agent. It needs no Google account to connect to a server. Its messages go to stderr. */
async function geminiCli(url, token) {
  const home = mkdtempSync(join(tmpdir(), 'gemini-')), env = { PATH: process.env.PATH, HOME: home, GEMINI_CLI_TRUST_WORKSPACE: 'true' };
  const run = async (...a) => { const r = await promisify(execFile)('npx', ['-y', '--ignore-scripts', '@google/gemini-cli@latest', ...a], { env, cwd: home, timeout: 120000 }); return r.stdout + r.stderr; };
  const version = await run('--version');
  await run('mcp', 'add', '-s', 'user', '--transport', 'http', '--header', `Authorization: Bearer ${token}`, 'axiom', url);
  return version + await run('mcp', 'list');
}

async function staging() {
  const ci = { authorization: 'Bearer ' + (await oidc(STAGING)) };
  const key = crypto.randomBytes(32).toString('hex');
  let cookie, csrf;
  await step('staging: owner setup link', async () => {
    const { code } = await (await post(STAGING + '/api/auth/staging-claim', {}, ci)).json();
    const r = await post(STAGING + '/api/auth/claim', { code, key });
    assert.equal(r.status, 200);
    cookie = r.headers.get('set-cookie').split(';')[0]; csrf = (await r.json()).csrf;
    assert.equal((await post(STAGING + '/api/auth/claim', { code, key })).status, 403);
  });
  const owner = { cookie, 'x-csrf': csrf };
  for (const [label, C, T, opt] of [['SDK 1.x', v1.Client, v1http.StreamableHTTPClientTransport, {}], ['SDK 2.x, protocol 2026-07-28', v2.Client, v2.StreamableHTTPClientTransport, { versionNegotiation: { mode: { pin: '2026-07-28' } } }]])
    await step(`staging: MCP with OAuth, ${label}`, async () => {
      const s = {}, redirect = 'http://localhost:9/cb';
      const p = { redirectUrl: redirect, clientMetadata: { client_name: label, redirect_uris: [redirect], token_endpoint_auth_method: 'none' }, state: () => 'x', clientInformation: () => s.c, saveClientInformation: (c) => { s.c = c; }, tokens: () => s.t, saveTokens: (t) => { s.t = t; }, redirectToAuthorization: (u) => { s.u = u; }, saveCodeVerifier: (v) => { s.v = v; }, codeVerifier: () => s.v };
      const url = new URL(STAGING + '/mcp'), t = new T(url, { authProvider: p });
      await assert.rejects(new C({ name: 'live', version: '1' }).connect(t));
      const html = await (await fetch(s.u, { headers: { cookie } })).text();
      const form = new URLSearchParams([...s.u.searchParams, ['csrf', /name="csrf" value="([^"]+)"/.exec(html)[1]], ['decision', 'allow'], ['role', 'agent']]);
      const back = new URL((await fetch(STAGING + '/oauth/authorize', { method: 'POST', redirect: 'manual', headers: { cookie }, body: form })).headers.get('location')).searchParams;
      await (label.startsWith('SDK 2') ? t.finishAuth(back) : t.finishAuth(back.get('code')));
      const client = new C({ name: 'live', version: '1' }, opt);
      await client.connect(new T(url, { authProvider: p }));
      const { tools } = await client.listTools();
      const r = await client.callTool({ name: 'status', arguments: {} });
      await client.close();
      return { tools: tools.length, status: r.structuredContent ? 'engine answered' : JSON.parse(r.content[0].text).error };
    });
  await step('staging: signed engine channel and free Workers AI', async () => {
    const files = (await (await post(STAGING + '/api/owner/engine-files', {}, owner)).json()).files;
    const code = /"pairingCode": "([\w-]+)"/.exec(files[0].source)[1], k = crypto.randomBytes(32).toString('hex');
    assert.equal((await post(STAGING + '/engine/pair', { code, key: k, url: 'https://script.google.com/macros/s/' + 'x'.repeat(30) + '/exec' })).status, 200);
    const out = {};
    for (const tier of ['small', 'large']) {
      const body = JSON.stringify({ tier, max_tokens: 400, messages: [{ role: 'user', content: 'Answer with exactly one JSON object and nothing else: {"done":true,"summary":"ok"}' }] });
      const ts = String(Date.now()), nonce = crypto.randomUUID();
      const r = await fetch(STAGING + '/engine/ai', { method: 'POST', body, headers: { 'x-ts': ts, 'x-nonce': nonce, 'x-sig': crypto.createHmac('sha256', k).update(['engine', '/engine/ai', ts, nonce, body].join('\n')).digest('hex') } });
      const j = await r.json();
      assert.equal(r.status, 200, JSON.stringify(j));
      assert.match(j.text, /"done"/);
      out[tier] = `${j.model}: ${j.tokens_in}+${j.tokens_out} tokens`;
    }
    out.usage = (await (await fetch(STAGING + '/api/owner/overview', { headers: { cookie } })).json()).workers_ai;
    return out;
  });
  await step('staging: the phone app, its files and the emergency page', async () => {
    const r = await fetch(STAGING + '/'), html = await r.text();
    assert.match(r.headers.get('content-security-policy'), /default-src 'none'.*frame-ancestors 'none'/);
    for (const f of [...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map((x) => x[1]).concat('/sw.js', '/know.js')) assert.equal((await fetch(STAGING + f)).status, 200, f);
    const e = await fetch(STAGING + '/connect/recovery', { redirect: 'manual' });
    assert.equal(e.status, 303); assert.match(e.headers.get('location'), /\/login/);
    return { build: (await (await fetch(STAGING + '/health')).json()).build };
  });
  await step('staging: the real Claude Code client connects', async () => {
    const { token } = await (await post(STAGING + '/api/owner/identities', { name: 'Claude Code', role: 'reader', days: 1 }, owner)).json();
    const out = await claudeCode(STAGING + '/mcp', token);
    assert.match(out, /axiom.*Connected/);
    return { version: out.split('\n')[0] };
  });
  await step('staging: the real Gemini CLI connects', async () => {
    const { token } = await (await post(STAGING + '/api/owner/identities', { name: 'Gemini CLI', role: 'reader', days: 1 }, owner)).json();
    const out = await geminiCli(STAGING + '/mcp', token);
    assert.match(out, /axiom.*- Connected/);
    return { version: out.trim().split('\n')[0] };
  });
  await step('staging: Google setup page, wrong client refused by the real Google', async () => {
    const page = await (await fetch(STAGING + '/connect/google', { headers: { cookie } })).text();
    assert.match(page, /uaiw-staging[^<]*\/connect\/google\/callback/);
    const r = await fetch(STAGING + '/connect/google/client', { method: 'POST', redirect: 'manual', headers: { cookie }, body: new URLSearchParams({ csrf, client_id: '1-a.apps.googleusercontent.com', client_secret: 'x'.repeat(30) }) });
    assert.equal(r.status, 400);
    assert.match(await r.text(), /did not accept/);
  });
  await post(STAGING + '/api/auth/logout', { everywhere: true }, owner);
}

async function production() {
  await step('production: health, metadata and closed doors', async () => {
    const h = await (await fetch(PROD + '/health')).json();
    assert.equal(h.ok, true);
    assert.equal((await (await fetch(PROD + '/.well-known/oauth-authorization-server')).json()).issuer, PROD);
    assert.equal((await post(PROD + '/mcp', {})).status, 401);
    assert.equal((await post(PROD + '/api/auth/staging-claim', {}, { authorization: 'Bearer ' + (await oidc(PROD)) })).status, 404);
    return { version: h.version, build: h.build };
  });
  // GitHub's identity tokens end after about five minutes, and these checks take longer.
  const ci = async () => ({ authorization: 'Bearer ' + (await oidc(PROD)) });
  const tool = async (name, args = {}) => { const r = await post(`${PROD}/api/v1/tools/${name}`, args, await ci()); const j = await r.json(); if (!r.ok) { const e = new Error(j.message); e.code = j.error; throw e; } return j.result; };
  await step('production: keyless REST identity', async () => (await (await fetch(PROD + '/api/v1/whoami', { headers: await ci() })).json()).result.role);
  let status;
  try { status = await tool('status'); } catch (e) { console.log(`SKIP production engine checks: ${e.code}`); return; }
  await step('production: Google engine status', async () => status);
  await step('production: schedules', async () => (await tool('schedule_list')).schedules);
  const run = process.env.GITHUB_RUN_ID;
  await step('production: shared memory in Google Drive', async () => {
    const { version } = await tool('memory_save', { key: 'live-check', value: `run ${run}` });
    assert.equal((await tool('memory_read', { key: 'live-check' })).value, `run ${run}`);
    return { version };
  });
  await step('production: checkpoint and handover', async () => {
    const t = await tool('task_create', { kind: 'external', title: `Live handover check ${run}`, idempotency_key: `live-${run}` });
    assert.equal((await tool('task_create', { kind: 'external', title: 'again', idempotency_key: `live-${run}` })).created, false);
    const a = await tool('task_claim', { id: t.id });
    await tool('task_checkpoint', { id: t.id, lease: a.lease, summary: 'first half', state: { half: 1 } });
    await tool('task_handover', { id: t.id, lease: a.lease, note: 'continue' });
    const b = await tool('task_claim', { id: t.id });
    assert.equal(b.checkpoint.state.half, 1);
    await assert.rejects(tool('task_finish', { id: t.id, lease: a.lease, ok: true }), (e) => e.code === 'lease_lost');
    return { finished: (await tool('task_finish', { id: t.id, lease: b.lease, ok: true, result: 'handover verified' })).status };
  });
  if (status.connections.github_app) await step('production: every repository imported read-only', async () => {
    const r = await tool('github_sync');
    assert.equal(r.connected, true);
    return { total: r.total, private: r.private, added: r.added.length, unreachable: r.unreachable.length };
  });
  // Reads the newest daily backup. Prints counts and reasons, never the names of the owner's repositories.
  await step('production: work that waits or failed', async () => (await tool('task_list', { limit: 200 })).tasks
    .filter((t) => ['paused', 'failed', 'running', 'queued'].includes(t.status)).map((t) => ({ kind: t.kind, status: t.status, attempts: t.attempts, error: t.error, updated: t.updated })));
  await step('production: daily backup of the repositories', async () => {
    const t = (await tool('task_list', { limit: 200 })).tasks.find((x) => x.kind === 'repo_backup');
    assert.ok(t, 'no backup task yet');
    if (t.status !== 'done') return { status: t.status, attempts: t.attempts, checkpoint: (await tool('task_get', { id: t.id })).checkpoints.at(-1)?.summary };
    const full = (await tool('task_get', { id: t.id })).result, r = Object.values(typeof full === 'string' ? JSON.parse(full) : full);
    return { finished: t.updated, repositories: r.length, stored: r.filter((x) => x.backup).length, empty: r.filter((x) => x.empty).length, failed: r.filter((x) => x.error).map((x) => x.error), backups: (await tool('status')).backups };
  });
  await step('production: Drive, backup, restore rehearsal and Google Cloud, run by the schedule', async () => {
    const { id } = await tool('task_create', { kind: 'self_test', title: `Live system test ${run}`, input: status.connections.github_app ? { repo: process.env.GITHUB_REPOSITORY } : {}, max_attempts: 1 });
    for (const until = Date.now() + 15 * 60000; ;) {
      const v = await tool('task_get', { id });
      if (v.status === 'done') { const r = typeof v.result === 'string' ? JSON.parse(v.result) : v.result; assert.ok(r.ok, JSON.stringify(r.steps)); return r.steps; }
      assert.ok(Date.now() < until && v.status !== 'failed', `${v.status} ${v.error ?? ''}`);
      await new Promise((r) => setTimeout(r, 20000));
    }
  });
  await step('production: tool lists for the OpenAI, Anthropic and Gemini formats', async () => {
    const out = {};
    for (const a of ['openai', 'openai-responses', 'anthropic', 'gemini']) { const r = await fetch(`${PROD}/api/v1/adapters/${a}?tools=status,task_list`, { headers: await ci() }); assert.equal(r.status, 200); const t = JSON.stringify(await r.json()); assert.ok(t.includes('"status"') && t.includes('"task_list"')); out[a] = t.length; }
    return out;
  });
  await step('production: work of a lost worker is taken over from its checkpoint', async () => {
    const t = await tool('task_create', { kind: 'external', title: `Live lost worker check ${run}` });
    const a = await tool('task_claim', { id: t.id, lease_seconds: 60 });
    await tool('task_checkpoint', { id: t.id, lease: a.lease, summary: 'then silence', state: { page: 7 } });
    await new Promise((r) => setTimeout(r, 65000));
    const b = await tool('task_claim', { id: t.id });
    assert.equal(b.checkpoint.state.page, 7);
    return { finished: (await tool('task_finish', { id: t.id, lease: b.lease, ok: true, result: 'taken over' })).status };
  });
  await step('production: a goal carried out by the background AI', async () => {
    const key = `live-agent-${run}`;
    const { id } = await tool('task_create', { kind: 'ai_agent', title: `Live AI goal ${run}`, input: { prompt: `Find out how many projects this workspace has. Save the number, digits only, with memory_save under the key "${key}". Then finish.` }, max_attempts: 2 });
    for (const until = Date.now() + 11 * 60000; ;) {
      const v = await tool('task_get', { id });
      // An empty free quota is a normal state. It proves nothing about the AI, so it is reported as not checked.
      if (v.status === 'paused') return `SKIP not proven, waits for free AI quota until ${v.next_run}`;
      if (v.status === 'done') { const saved = (await tool('memory_read', { key })).value; const n = (await tool('project_list')).projects.length; assert.equal(Number(saved), n); return { projects: n, steps: v.checkpoints.length }; }
      assert.ok(Date.now() < until && v.status !== 'failed', `${v.status} ${v.error ?? ''} | ${v.checkpoints.map((c) => c.summary).join(' | ')}`);
      await new Promise((r) => setTimeout(r, 20000));
    }
  });
  await step('production: work done by Google\'s own schedule', async () => {
    const t = await tool('task_create', { kind: 'ai_prompt', title: `Live schedule check ${run}`, input: { prompt: 'Reply with the single word: ready' } });
    const until = Date.now() + 8 * 60000;
    for (;;) {
      const v = await tool('task_get', { id: t.id });
      if (v.status === 'paused') return `SKIP not proven, waits for free AI quota until ${v.next_run}`;
      if (v.status === 'done') return { result: v.result, last_trigger_run: (await tool('status')).scheduler.last_trigger_run };
      assert.ok(Date.now() < until && v.status !== 'failed', `${v.status} ${v.error ?? ''}`);
      await new Promise((r) => setTimeout(r, 20000));
    }
  });
}
/** YouTube, Gmail and the public pages. These run in the gateway and do not need the engine. */
async function services() {
  const ci = { authorization: 'Bearer ' + (await oidc(PROD)) };
  const tool = async (name, args = {}) => { const r = await post(`${PROD}/api/v1/tools/${name}`, args, ci); const j = await r.json(); assert.ok(r.ok, j.message); return j.result; };
  await step('production: public pages and closed Google setup', async () => {
    for (const [p, words] of [['/about', /Privacy Policy/], ['/privacy', /Limited Use/], ['/terms', /YouTube Terms of Service/]]) { const r = await fetch(PROD + p); assert.equal(r.status, 200); assert.match(await r.text(), words); }
    assert.match((await fetch(PROD + '/connect/google', { redirect: 'manual' })).headers.get('location'), /^\/login/);
  });
  // Real requests to YouTube and Gmail once the owner has connected them. Prints counts, never content.
  await step('production: connected services', async () => {
    const { services } = await tool('connection_status', { check: true });
    for (const s of services.filter((x) => x.connected)) assert.equal(s.live_check.ok, true, `${s.service}: ${s.live_check.message}`);
    for (const s of services) if (s.connected && s.access_ends !== 'no end date') { console.log(`WARN ${s.service}: Google ends this access at ${s.access_ends}`); assert.ok(Date.parse(s.access_ends) > Date.now() + 2 * 864e5, `${s.service} access ends within two days`); }
    return services.map((s) => (s.connected ? { [s.service]: s.live_check, access_ends: s.access_ends } : `SKIP ${s.service}: not connected`));
  });
  await step('production: real token renewal, Gmail draft, approval view and cleanup, nothing sent', async () => {
    const r = await post(PROD + '/api/v1/drill', {}, ci), j = await r.json();
    assert.equal(r.status, 200, j.message);
    for (const v of Object.values(j.result)) if (typeof v === 'object') assert.ok(Object.values(v).every((x) => x === true), JSON.stringify(j.result));
    return j.result;
  });
}
const PARTS = { staging, services, production };
await Promise.all((process.argv[2] ? [process.argv[2]] : Object.keys(PARTS)).map((k) => PARTS[k]()));
process.exit(failed ? 1 : 0);
