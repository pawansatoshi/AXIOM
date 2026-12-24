// Test double for the Google side: the Apps Script services the engine uses, plus an in-memory Drive and
// GitHub behind UrlFetchApp. Used by tests only. Nothing here ships.
import crypto from 'node:crypto';
import vm from 'node:vm';
import { crc32, gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { engineSource } from '../scripts/build.mjs';

const bytes = (v) => (Buffer.isBuffer(v) ? v : v && v._b ? v._b : Array.isArray(v) ? Buffer.from(v.map((x) => x & 255)) : Buffer.from(String(v ?? ''), 'utf8'));
const signed = (b) => [...b].map((x) => (x > 127 ? x - 256 : x));

/** A plain ZIP without compression. */
function zip(files) {
  const parts = [], index = []; let at = 0;
  for (const [name, data] of files) {
    const n = Buffer.from(name), h = Buffer.alloc(30), c = Buffer.alloc(46), crc = crc32(data);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt32LE(crc, 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc, 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    parts.push(h, n, data); index.push(c, n); at += 30 + n.length + data.length;
  }
  const dir = Buffer.concat(index), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, dir, end]);
}

export function makeGoogle(opts = {}) {
  const g = { clock: Date.now(), props: new Map(), cache: new Map(), files: new Map(), triggers: [], requests: [], routes: [], n: 0, failNext: null };
  g.route = (method, re, fn) => g.routes.unshift({ method, re, fn });
  const blob = (b, type) => ({ getBytes: () => signed(b), getDataAsString: () => b.toString('utf8'), setContentType() { return this; }, getContentType: () => type, _b: b });

  // ---- Drive ----
  const view = (f) => ({ id: f.id, name: f.name, mimeType: f.mimeType, parents: f.parents, size: String(f.data.length), sha256Checksum: crypto.createHash('sha256').update(f.data).digest('hex'), trashed: f.trashed, modifiedTime: new Date(f.modified).toISOString(), webViewLink: 'https://drive.google.com/file/d/' + f.id });
  const drive = (method, u, req) => {
    const up = u.pathname.startsWith('/upload/');
    const [, id, sub, rev] = /\/drive\/v3\/files(?:\/([^/]+))?(?:\/([^/]+))?(?:\/([^/]+))?$/.exec(u.pathname);
    if (!id && method === 'GET') {
      const query = u.searchParams.get('q');
      const un = (s) => s.replace(/\\(.)/g, '$1');
      let list = [...g.files.values()].filter((f) => !f.trashed);
      for (const part of query.split(/ and (?=(?:[^']*'[^']*')*[^']*$)/)) {
        let m;
        if ((m = /^name='(.*)'$/.exec(part))) list = list.filter((f) => f.name === un(m[1]));
        else if ((m = /^'(.*)' in parents$/.exec(part))) list = list.filter((f) => f.parents.includes(m[1]));
        else if ((m = /^mimeType='(.*)'$/.exec(part))) list = list.filter((f) => f.mimeType === m[1]);
        else if ((m = /^mimeType!='(.*)'$/.exec(part))) list = list.filter((f) => f.mimeType !== m[1]);
        else if ((m = /^name contains '(.*)'$/.exec(part))) list = list.filter((f) => f.name.includes(un(m[1])));
        else if ((m = /^fullText contains '(.*)'$/.exec(part))) list = list.filter((f) => (f.name + f.data).toLowerCase().includes(un(m[1])));
        else if (part !== 'trashed=false') throw new Error('Drive test double does not know: ' + part);
      }
      return { files: list.sort((a, b) => (u.searchParams.get('orderBy') === 'createdTime' ? a.seq - b.seq : b.modified - a.modified || b.seq - a.seq)).slice(0, Number(u.searchParams.get('pageSize') || 100)).map(view) };
    }
    if (!id && method === 'POST') {
      const m = JSON.parse(req.payload);
      const f = { id: 'file' + String(++g.n).padStart(6, '0'), seq: g.n, name: m.name, mimeType: m.mimeType || 'application/octet-stream', parents: m.parents || ['root'], trashed: false, data: Buffer.alloc(0), revs: [], modified: g.clock };
      g.files.set(f.id, f);
      return view(f);
    }
    const f = g.files.get(id);
    if (!f) return [404, { error: { message: 'File not found: ' + id } }];
    if (sub === 'revisions' && !rev) return { revisions: f.revs.map((r, i) => ({ id: String(i), modifiedTime: new Date(r.at).toISOString() })) };
    if (sub === 'revisions') return f.revs[Number(rev)].data;
    if (sub === 'export') return f.data.subarray(0, 2).equals(Buffer.from('PK')) ? f.data.toString('utf8').replace(/<[^>]*>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') : f.data;
    if (method === 'GET') return u.searchParams.get('alt') === 'media' ? f.data : view(f);
    if (method === 'DELETE') { g.files.delete(id); return [204, {}]; }
    if (method === 'PATCH' && up) { f.data = bytes(req.payload); f.revs.push({ at: g.clock, data: f.data }); f.modified = g.clock; return view(f); }
    if (method === 'PATCH') { Object.assign(f, JSON.parse(req.payload)); return view(f); }
    return [405, {}];
  };

  const fetch = (url, req = {}) => {
    const method = (req.method || 'get').toUpperCase();
    const u = new URL(url);
    g.requests.push({ method, url, headers: req.headers || {}, payload: req.payload });
    if (g.failNext) { const e = g.failNext; g.failNext = null; throw e; }
    let out;
    const custom = g.routes.find((r) => r.method === method && r.re.test(url));
    if (custom) out = custom.fn(u, req);
    else if (u.pathname === '/drive/v3/about') out = { storageQuota: { limit: '1000', usage: String(g.storage ?? 100) } };
    else if (u.hostname === 'www.googleapis.com' && u.pathname.includes('/drive/v3/files')) out = drive(method, u, req);
    else throw new Error('Unexpected request in test: ' + method + ' ' + url);
    let status = 200, headers = {};
    if (Array.isArray(out) && typeof out[0] === 'number') [status, out, headers = {}] = out;
    const b = Buffer.isBuffer(out) ? out : Buffer.from(typeof out === 'string' ? out : JSON.stringify(out ?? {}));
    if (status >= 400 && !req.muteHttpExceptions) throw new Error('HTTP ' + status);
    return { getResponseCode: () => status, getHeaders: () => headers, getContentText: () => b.toString('utf8'), getBlob: () => blob(b) };
  };

  let locked = false;
  g.locks = 0;
  const globals = {
    console, URL: undefined,
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (g.props.has(k) ? g.props.get(k) : null), setProperty: (k, v) => { if (String(v).length > 9000) throw new Error('Property value too large'); g.props.set(k, String(v)); }, deleteProperty: (k) => g.props.delete(k), getKeys: () => [...g.props.keys()], getProperties: () => Object.fromEntries(g.props), setProperties: (o) => { for (const [k, v] of Object.entries(o)) { if (Buffer.byteLength(v) > 9000) throw new Error('Property value too large'); g.props.set(k, v); } if ([...g.props].reduce((n, [k, v]) => n + k.length + v.length, 0) > 500000) throw new Error('You have exceeded the property storage quota'); } }) },
    CacheService: { getScriptCache: () => ({ get: (k) => { const e = g.cache.get(k); return e && e.until > g.clock ? e.v : null; }, put: (k, v, s) => { if (v.length > 100000) throw new Error('Argument too large: value'); g.cache.set(k, { v, until: g.clock + s * 1000 }); } }) },
    // Not reentrant, like a second execution would see it. A nested lock in the engine is a bug.
    LockService: { getScriptLock: () => ({ tryLock: () => { if (locked) throw new Error('nested lock'); if (g.busy) return false; locked = true; g.locks++; return true; }, releaseLock: () => { locked = false; } }) },
    ScriptApp: {
      getOAuthToken: () => 'test-token', getService: () => ({ getUrl: () => opts.url || 'https://script.google.com/macros/s/AKfycbTESTTESTTESTTESTTEST/exec' }),
      getProjectTriggers: () => g.triggers.slice(), deleteTrigger: (t) => g.triggers.splice(g.triggers.indexOf(t), 1),
      newTrigger: (fn) => ({ timeBased: () => ({ everyMinutes: (n) => ({ create: () => g.triggers.push({ getHandlerFunction: () => fn, every: n }) }) }) }),
    },
    Utilities: {
      getUuid: () => crypto.randomUUID(), sleep: (ms) => { g.clock += ms; }, Charset: { UTF_8: 'utf8' }, DigestAlgorithm: { SHA_256: "sha256", SHA_1: "sha1" },
      computeDigest: (a, v) => signed(crypto.createHash(a).update(bytes(v)).digest()),
      computeHmacSha256Signature: (v, k) => signed(crypto.createHmac('sha256', k).update(v).digest()),
      computeRsaSha256Signature: (v, pem) => signed(crypto.sign('sha256', Buffer.from(v), pem)),
      base64Encode: (v) => bytes(v).toString('base64'), base64Decode: (s) => signed(Buffer.from(s, 'base64')),
      base64EncodeWebSafe: (v) => bytes(v).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
      newBlob: (b, type, name) => Object.assign(blob(bytes(b), type), { name }), zip: (blobs) => blob(zip(blobs.map((b) => [b.name, b._b]))), ungzip: (b) => { if (b.getContentType() !== 'application/x-gzip') throw new Error('Invalid argument'); return blob(gunzipSync(b._b)); }, unzip: () => g.zip.map((f) => ({ getName: () => f.name, getBytes: () => signed(Buffer.from(f.data)) })),
    },
    UrlFetchApp: { fetch },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (t) => ({ text: t, setMimeType() { return this; } }) },
  };
  delete globals.URL;
  const context = vm.createContext(globals);
  // The engine reads time through Date, so tests can move the clock.
  vm.runInContext('(function(f){const D=Date;Date=class extends D{constructor(...a){super(...(a.length?a:[f()]))}static now(){return f()}};})', context)(() => g.clock);
  vm.runInContext(engineSource().replace('return { setup: setup', 'return { cronMatches: cronMatches, cronDue: cronDue, call: call, askAI: askAI, readState: readState, tx: tx, http: http, redact: redact, firstJson: firstJson, runApproved: runApproved, setup: setup'), context);
  g.engine = vm.runInContext('Engine', context);
  /** Installs the real Main.gs, as the owner would paste it. */
  g.paste = (source) => { vm.runInContext(source ?? 'var CONFIG = ' + JSON.stringify(g.config) + ';\n' + readFileSync(new URL('../engine/Main.gs', import.meta.url), 'utf8'), context); return { open: () => vm.runInContext('doGet()', context).text, post: (raw) => { context.__e = { postData: { contents: raw } }; return vm.runInContext('doPost(__e)', context).text; }, schedule: () => vm.runInContext('onSchedule()', context), engine: () => vm.runInContext('engine_()', context) }; };
  g.context = context;
  g.config = { gateway: opts.gateway || 'https://gateway.test', pairingCode: 'code', cloudProject: 'cs-test' };
  /** Runs setup against a gateway that always accepts the pairing. */
  g.install = () => { g.route('POST', /\/engine\/pair$/, (_u, r) => { g.key = JSON.parse(r.payload).key; return { paired: true }; }); g.engine.setup(g.config, 'https://script.google.com/macros/s/AKfycbTESTTESTTESTTESTTEST/exec'); return g; };
  g.file = (name) => [...g.files.values()].find((f) => f.name === name && !f.trashed);
  g.pass = (ms) => { g.clock += ms; };
  g.quiet = () => g.engine.tx((s) => { for (const c of Object.values(s.schedules)) c.enabled = false; });
  return g;
}
export const OWNER = { id: 'owner', name: 'owner', role: 'owner', repos: ['*'] };
export const AGENT = { id: 'a1', name: 'Claude', role: 'agent', repos: ['*'] };
export const AGENT2 = { id: 'a2', name: 'Gemini', role: 'agent', repos: ['*'] };
export const READER = { id: 'r1', name: 'Reader', role: 'reader', repos: ['*'] };
