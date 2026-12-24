// AXIOM on one computer: the same app and the same engine, without Google, Cloudflare or any subscription.
//   node axiom.mjs                         start, then open the address it prints
//   node axiom.mjs --import copy.json      first fill a new workspace with the file from Vault > Portable copy
// Options: --data <folder> (default ./axiom-data), --port 8787, --model <name>, --model-url <OpenAI-compatible address>
import crypto from 'node:crypto';
import http from 'node:http';
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { MessageChannel, Worker, isMainThread, parentPort, receiveMessageOnPort, workerData } from 'node:worker_threads';
import { Store, runEngine } from './google.mjs';
import { ENGINE, PAID, UI } from 'axiom:files';

const OWNER = { id: 'owner', name: 'owner', role: 'owner', repos: ['*'] };
const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/;

// ---- the engine's thread: strictly one thing after the other, as in Apps Script ----
if (!isMainThread && workerData && workerData.axiom) {
  const store = new Store(workerData.db), flag = new Int32Array(new SharedArrayBuffer(4));
  /** The main thread does the request while this one sleeps. */
  const ask = (m) => {
    const { port1, port2 } = new MessageChannel();
    Atomics.store(flag, 0, 0);
    parentPort.postMessage({ ...m, port: port2, flag }, [port2]);
    Atomics.wait(flag, 0, 0);
    const r = receiveMessageOnPort(port1).message; port1.close();
    if (r.error) throw new Error(r.error);
    return { ...r, body: Buffer.from(r.body) };
  };
  const engine = runEngine(ENGINE, store, {
    lock: workerData.lock, me: workerData.me, fetchSync: (method, url, headers, body, follow) => ask({ kind: 'fetch', method, url, headers, body, follow }),
    local: (path, body) => { if (path !== '/engine/ai') return [404, { error: 'not_found', message: 'Not part of the portable AXIOM' }]; const r = ask({ kind: 'model', body }); return [r.status, r.body]; },
  });
  parentPort.on('message', ({ id, op, args }) => {
    try {
      const out = op === 'call' ? engine.call(args.name, args.args, OWNER) : op === 'tick' ? (store.run("DELETE FROM props WHERE k LIKE 'runtime:%'"), engine.tick('trigger', 300000)) : op === 'setup' ? engine.setup({ gateway: 'https://axiom.local' }, null) : engine.importCopy(args);
      engine.flushLog();
      parentPort.postMessage({ id, result: JSON.stringify(out ?? null) });
    } catch (e) { parentPort.postMessage({ id, error: e.code || 'internal', message: e.code ? e.message : 'Internal engine error: ' + e.message }); }
  });
  store.run("INSERT OR IGNORE INTO props VALUES('key',?)", crypto.randomBytes(32).toString('hex'));
}

/** Opens the encrypted file. The code is checked before anything is decrypted. */
export function openCopy(raw, pass) {
  const b = JSON.parse(raw);
  if (b.format !== 'axiom-portable-1' || !Number.isInteger(b.iterations) || b.iterations < 100000 || b.iterations > 1e7) throw new Error('This is not a portable copy of AXIOM');
  const keys = crypto.pbkdf2Sync(pass.normalize('NFKC'), Buffer.from(b.salt, 'base64'), b.iterations, 64, 'sha256'), data = Buffer.from(b.data, 'base64');
  const tag = crypto.createHmac('sha256', keys.subarray(32)).update([b.format, b.iterations, b.salt, b.iv, ''].join('\n')).update(data).digest(), given = Buffer.from(b.tag, 'base64');
  if (given.length !== 32 || !crypto.timingSafeEqual(tag, given)) throw new Error('Wrong passphrase, or the file was damaged');
  const d = crypto.createDecipheriv('aes-256-cbc', keys.subarray(0, 32), Buffer.from(b.iv, 'base64'));
  return JSON.parse(Buffer.concat([d.update(data), d.final()]).toString('utf8'));
}

export async function host({ data, port = 8787, model, modelUrl = 'http://127.0.0.1:11434/v1', modelKey = '', every = 60000, copy = null, worker = import.meta.url }) {
  if (!LOOPBACK.test(modelUrl) && !/^https:\/\//.test(modelUrl)) throw new Error('--model-url must be on this computer or start with https://');
  if (PAID.test(new URL(modelUrl).hostname)) throw new Error(new URL(modelUrl).hostname + ' has no free use, so AXIOM does not connect to it');
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const db = join(data, 'axiom.db'), store = new Store(db);
  chmodSync(db, 0o600);
  const lock = new Int32Array(new SharedArrayBuffer(4));
  const answer = (m, r) => { m.port.postMessage(r); Atomics.store(m.flag, 0, 1); Atomics.notify(m.flag, 0); };
  async function outside(m) {
    try {
      if (m.kind === 'model') {
        const p = JSON.parse(m.body);
        const say = (status, o) => ({ status, body: Buffer.from(JSON.stringify(o)) });
        if (!model) return answer(m, say(503, { error: 'no_model', message: 'No model was chosen. Start AXIOM with --model' }));
        let r;
        try { r = await fetch(modelUrl.replace(/\/+$/, '') + '/chat/completions', { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json', ...(modelKey ? { authorization: 'Bearer ' + modelKey } : {}) }, body: JSON.stringify({ model, messages: p.messages, max_tokens: p.max_tokens, stream: false, ...(p.json ? { response_format: { type: 'json_object' } } : {}) }), signal: AbortSignal.timeout(900000) }); }
        catch { return answer(m, say(503, { error: 'no_model', message: 'The model at ' + modelUrl + ' does not answer' })); }
        const j = await r.json().catch(() => null), text = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
        if (r.status !== 200 || typeof text !== 'string') return answer(m, say(502, { error: 'model_failed', message: 'The model answered HTTP ' + r.status }));
        return answer(m, say(200, { text, model: j.model || model, tokens_in: (j.usage || {}).prompt_tokens || 0, tokens_out: (j.usage || {}).completion_tokens || 0 }));
      }
      const r = await fetch(m.url, { method: m.method, headers: m.headers, body: m.body ?? undefined, redirect: m.follow ? 'follow' : 'manual', signal: AbortSignal.timeout(60000) });
      const size = Number(r.headers.get('content-length') || 0); if (size > 60e6) throw new Error('The answer is too large');
      answer(m, { status: r.status, headers: Object.fromEntries(r.headers), body: Buffer.from(await r.arrayBuffer()) });
    } catch (e) { answer(m, { error: 'Not reachable: ' + new URL(m.url || modelUrl).hostname + ' (' + e.message + ')' }); }
  }
  /** Two engines share the storage: one serves the app, the other does the background work. */
  const engine = (me) => {
    const wait = new Map(); let n = 0, w, dead = false;
    const boot = () => {
      w = new Worker(typeof worker === 'string' && worker.startsWith('file:') ? new URL(worker) : worker, { workerData: { axiom: true, db, lock, me } });
      w.on('message', (m) => { if (m.kind) return outside(m); const p = wait.get(m.id); wait.delete(m.id); if (p) m.error ? p[1](Object.assign(new Error(m.message), { code: m.error })) : p[0](JSON.parse(m.result)); });
      const gone = (e) => { wait.forEach((p) => p[1](Object.assign(new Error('The engine stopped: ' + (e && e.message || 'unknown')), { code: 'engine_stopped' }))); wait.clear(); if (!dead) { if (Atomics.compareExchange(lock, 0, me, 0) === me) Atomics.notify(lock, 0); setTimeout(boot, 1000); } };
      w.once('error', gone); w.once('exit', () => { if (wait.size) gone(); });
    };
    boot();
    return { ask: (op, args) => new Promise((yes, no) => { const id = ++n; wait.set(id, [yes, no]); w.postMessage({ id, op, args }); }), stop: () => { dead = true; return w.terminate(); } };
  };
  const front = engine(1), behind = engine(2);
  await front.ask('setup');
  const imported = copy ? await front.ask('import', copy) : null;

  // ---- sign-in, the same screens as in the cloud ----
  const get = (k) => (store.one('SELECT v FROM props WHERE k=?', 'host:' + k) || {}).v, set = (k, v) => store.run('INSERT INTO props VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', 'host:' + k, v);
  const hash = (v) => crypto.createHash('sha256').update(v).digest('hex'), same = (a, b) => crypto.timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)));
  if (!get('salt')) set('salt', crypto.randomBytes(16).toString('base64url'));
  const claim = get('owner') ? null : crypto.randomBytes(18).toString('base64url');
  const sessions = new Map(); let wrong = [];
  const session = (q) => { const m = /(?:^|; )axiom=([\w-]+)/.exec(q.headers.cookie || ''), s = m && sessions.get(hash(m[1])); return s && s.until > Date.now() ? s : null; };
  const open = (a) => { const id = crypto.randomBytes(32).toString('base64url'), s = { csrf: crypto.randomBytes(18).toString('base64url'), until: Date.now() + 30 * 864e5 }; sessions.set(hash(id), s); a.setHeader('set-cookie', `axiom=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000`); return { ok: true, csrf: s.csrf }; };
  const refuse = (status, error, message) => Object.assign(new Error(message), { status, code: error });
  const readBody = (q) => new Promise((yes, no) => { const parts = []; let n = 0; q.on('data', (d) => { n += d.length; if (n > 2e6) { no(refuse(413, 'too_large', 'Too large')); q.destroy(); } else parts.push(d); }); q.on('end', () => { try { yes(JSON.parse(Buffer.concat(parts).toString() || '{}')); } catch { no(refuse(400, 'invalid_arguments', 'Not JSON')); } }); q.on('error', no); });
  let names;
  async function api(q, a, path) {
    const s = session(q);
    if (path === '/api/auth/state') return { claimed: !!get('owner'), salt: get('salt'), iterations: 600000, signed_in: !!s, csrf: s ? s.csrf : undefined };
    if (q.method === 'POST' && ((q.headers.origin && !names.includes(q.headers.origin.replace(/^http:\/\//, ''))) || !/^application\/json/.test(q.headers['content-type'] || ''))) throw refuse(403, 'forbidden', 'Not allowed');
    if (path === '/api/auth/claim' || path === '/api/auth/login') {
      const b = await readBody(q);
      wrong = wrong.filter((t) => t > Date.now() - 900000); if (wrong.length >= 10) throw refuse(429, 'rate_limited', 'Too many attempts. Try again in 15 minutes');
      if (typeof b.key !== 'string' || !/^[0-9a-f]{64}$/.test(b.key)) throw refuse(400, 'invalid_arguments', 'The key is missing');
      if (path.endsWith('claim')) { if (get('owner') || !claim || !same(String(b.code), claim)) { wrong.push(Date.now()); throw refuse(403, 'forbidden', 'This setup link is not valid'); } set('owner', hash(get('salt') + b.key)); return open(a); }
      if (!get('owner') || !same(hash(get('salt') + b.key), get('owner'))) { wrong.push(Date.now()); throw refuse(401, 'wrong_passphrase', 'Wrong passphrase'); }
      return open(a);
    }
    if (!s) throw refuse(401, 'login_required', 'Sign in first');
    if (q.method === 'POST' && q.headers['x-csrf'] !== s.csrf) throw refuse(403, 'forbidden', 'Please reload the page');
    if (path === '/api/auth/logout') { const m = /axiom=([\w-]+)/.exec(q.headers.cookie), b = await readBody(q); if (b.everywhere) sessions.clear(); else sessions.delete(hash(m[1])); a.setHeader('set-cookie', 'axiom=; Path=/; Max-Age=0'); return { ok: true }; }
    if (path === '/api/owner/overview') return { portable: true, engine: { paired: 1 }, watchdog: null, services: [], gateway_approvals: 0, identities: [], mcp_url: '' };
    if (path === '/api/owner/audit') return { entries: [] };
    const t = /^\/api\/v1\/tools\/([a-z_]+)$/.exec(path);
    if (t && q.method === 'POST') return { ok: true, result: await front.ask('call', { name: t[1], args: await readBody(q) }) };
    throw refuse(404, 'not_found', 'This part needs the cloud version of AXIOM');
  }
  const FILES = { '/app.js': [UI.app, 'text/javascript'], '/know.js': [UI.know, 'text/javascript'], '/app.css': [UI.css, 'text/css'], '/sw.js': [UI.sw, 'text/javascript'], '/icon.svg': [UI.icon, 'image/svg+xml'], '/manifest.webmanifest': [UI.manifest, 'application/manifest+json'] };
  const server = http.createServer(async (q, a) => {
    const path = q.url.split('?')[0];
    const send = (status, type, body) => { a.writeHead(status, { 'content-type': type + '; charset=utf-8', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; manifest-src 'self'; worker-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" }); a.end(q.method === 'HEAD' ? undefined : body); };
    try {
      // A foreign name that points to this computer must not reach it (DNS rebinding).
      if (!names.includes(q.headers.host)) return send(421, 'text/plain', 'Open AXIOM through ' + names[0]);
      if (path.startsWith('/api/')) return send(200, 'application/json', JSON.stringify(await api(q, a, path)));
      if (FILES[path]) return send(200, FILES[path][1], FILES[path][0]);
      if (['/', '/login', '/setup'].includes(path)) return send(200, 'text/html', UI.shell);
      send(404, 'text/plain', 'Not found');
    } catch (e) {
      const status = e.status || { not_found: 404, invalid_arguments: 400, forbidden: 403, conflict: 409, quota_exhausted: 429, busy: 503 }[e.code] || 500;
      if (!a.headersSent) send(status, 'application/json', JSON.stringify({ ok: false, error: e.code || 'internal', message: e.message }));
    }
  });
  await new Promise((yes, no) => { server.once('error', no); server.listen(port, '127.0.0.1', yes); });
  const real = server.address().port; names = ['localhost:' + real, '127.0.0.1:' + real];
  let busy = null, stopped = false;
  const beat = () => { if (!busy && !stopped) busy = behind.ask('tick').catch((e) => console.error('schedule:', e.message)).finally(() => { busy = null; }); return busy; };
  const timer = setInterval(beat, every); beat();
  return { url: 'http://localhost:' + real, claim, imported, beat, ask: front.ask, stop: async () => { stopped = true; clearInterval(timer); server.closeAllConnections(); await new Promise((r) => server.close(r)); await Promise.all([front.stop(), behind.stop()]); store.db.close(); } };
}

async function main() {
  const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };
  const data = arg('data', './axiom-data'), file = arg('import');
  let copy = null;
  if (file) {
    if (existsSync(join(data, 'axiom.db'))) throw new Error(data + ' already holds a workspace. Choose a new folder with --data');
    let pass = process.env.AXIOM_PORTABLE_PASSPHRASE;
    if (!pass) { const rl = createInterface({ input: process.stdin, output: process.stdout }); pass = await rl.question('Passphrase of the copy: '); rl.close(); }
    copy = openCopy(readFileSync(file, 'utf8'), pass);
  }
  const h = await host({ data, port: Number(arg('port', 8787)), model: arg('model', process.env.AXIOM_MODEL), modelUrl: arg('model-url', process.env.AXIOM_MODEL_URL || undefined), modelKey: process.env.AXIOM_MODEL_KEY || '', copy });
  if (h.imported) console.log('Imported', h.imported.tasks, 'tasks,', h.imported.memory, 'memory files and', h.imported.chats, 'chats. Work stays stopped until you tap "Resume work", because the original may still run.');
  console.log(h.claim ? 'First start. Open this link and choose a passphrase:\n' + h.url + '/setup#' + h.claim : 'AXIOM runs at ' + h.url);
  for (const s of ['SIGINT', 'SIGTERM']) process.once(s, () => { h.stop().finally(() => process.exit(0)); });
}
if (isMainThread && process.argv[1] && fileURLToPath(import.meta.url) === (await import('node:fs')).realpathSync(process.argv[1])) main().catch((e) => { console.error(e.message); process.exit(1); });
