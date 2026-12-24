// The Apps Script services that the engine uses, on one SQLite file. This is what lets the same engine run on any
// computer without Google. Files, properties and the cache are written in transactions, so a crash loses nothing.
import crypto from 'node:crypto';
import vm from 'node:vm';
import { crc32, inflateRawSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';

const bytes = (v) => (Buffer.isBuffer(v) ? v : v instanceof Uint8Array ? Buffer.from(v) : v && v._b ? v._b : Array.isArray(v) ? Buffer.from(v.map((x) => x & 255)) : Buffer.from(String(v ?? ''), 'utf8'));
const signed = (b) => Array.from(b, (x) => (x > 127 ? x - 256 : x));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const KEEP = 5; // older versions of each file

export function zip(files) {
  const parts = [], index = []; let at = 0;
  for (const [name, data] of files) {
    const n = Buffer.from(name), h = Buffer.alloc(30), c = Buffer.alloc(46), crc = crc32(data);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x800, 6); h.writeUInt32LE(crc, 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x800, 8); c.writeUInt32LE(crc, 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    parts.push(h, n, data); index.push(c, n); at += 30 + n.length + data.length;
  }
  const dir = Buffer.concat(index), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, dir, end]);
}
export function unzip(b) {
  let e = b.length - 22;
  while (e >= 0 && b.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('Not a zip file');
  const out = []; let p = b.readUInt32LE(e + 16), total = 0;
  for (let i = b.readUInt16LE(e + 10); i > 0; i--) {
    const method = b.readUInt16LE(p + 10), crc = b.readUInt32LE(p + 16), size = b.readUInt32LE(p + 20), full = b.readUInt32LE(p + 24), n = b.readUInt16LE(p + 28), at = b.readUInt32LE(p + 42);
    if ((total += full) > 500e6) throw new Error('The zip file is too large');
    const from = at + 30 + b.readUInt16LE(at + 26) + b.readUInt16LE(at + 28), raw = b.subarray(from, from + size);
    const data = method === 0 ? raw : method === 8 ? inflateRawSync(raw, { maxOutputLength: Math.max(1, full) }) : null;
    if (!data || data.length !== full || crc32(data) !== crc) throw new Error('A file in the zip is damaged');
    out.push([b.toString('utf8', p + 46, p + 46 + n), data]);
    p += 46 + n + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
  }
  return out;
}

export class Store {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=30000;
      CREATE TABLE IF NOT EXISTS props(k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS cache(k TEXT PRIMARY KEY, v TEXT NOT NULL, until INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY, seq INTEGER, name TEXT, mime TEXT, parent TEXT, trashed INTEGER DEFAULT 0, modified INTEGER, sha TEXT, data BLOB);
      CREATE INDEX IF NOT EXISTS files_place ON files(parent, name);
      CREATE TABLE IF NOT EXISTS revs(id INTEGER PRIMARY KEY, file TEXT, at INTEGER, data BLOB);
      CREATE INDEX IF NOT EXISTS revs_file ON revs(file);`);
    this.q = {};
  }
  run(sql, ...a) { return (this.q[sql] ||= this.db.prepare(sql)).run(...a); }
  one(sql, ...a) { return (this.q[sql] ||= this.db.prepare(sql)).get(...a); }
  all(sql, ...a) { return (this.q[sql] ||= this.db.prepare(sql)).all(...a); }
  write(id, data) {
    const now = Date.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.run('INSERT INTO revs(file,at,data) SELECT id,modified,data FROM files WHERE id=? AND length(data)>0 AND length(data)<5000000', id);
      this.run('DELETE FROM revs WHERE file=? AND id NOT IN (SELECT id FROM revs WHERE file=? ORDER BY id DESC LIMIT ?)', id, id, KEEP);
      this.run('UPDATE files SET data=?, sha=?, modified=? WHERE id=?', data, sha(data), now, id);
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
}

const COLS = 'id,name,mime,parent,trashed,modified,sha,length(data) AS size';
const view = (f) => ({ id: f.id, name: f.name, mimeType: f.mime, parents: [f.parent], size: String(f.size), sha256Checksum: f.sha, trashed: !!f.trashed, modifiedTime: new Date(f.modified).toISOString(), webViewLink: '' });
/** The part of Google Drive's interface that the engine calls. Returns [status, body]. */
export function drive(store, method, u, req) {
  if (u.pathname === '/drive/v3/about') return [200, { storageQuota: {} }];
  const m = /\/drive\/v3\/files(?:\/([^/]+))?(?:\/([^/]+))?(?:\/([^/]+))?$/.exec(u.pathname);
  if (!m) return [404, { error: { message: 'Not part of the local storage' } }];
  const [, id, sub, rev] = m;
  if (!id && method === 'GET') {
    const un = (s) => s.replace(/\\(.)/g, '$1'), where = ['trashed=0'], args = [];
    for (const part of (u.searchParams.get('q') || '').split(/ and (?=(?:[^']*'(?:[^'\\]|\\.)*')*[^']*$)/)) {
      let x;
      if ((x = /^name='(.*)'$/s.exec(part))) { where.push('name=?'); args.push(un(x[1])); }
      else if ((x = /^'(.*)' in parents$/.exec(part))) { where.push('parent=?'); args.push(x[1]); }
      else if ((x = /^mimeType(!?)='(.*)'$/.exec(part))) { where.push('mime' + (x[1] ? '<>' : '=') + '?'); args.push(x[2]); }
      else if ((x = /^name contains '(.*)'$/s.exec(part))) { where.push('instr(name,?)>0'); args.push(un(x[1])); }
      else if ((x = /^fullText contains '(.*)'$/s.exec(part))) { where.push("instr(lower(name||' '||CAST(data AS TEXT)),lower(?))>0"); args.push(un(x[1])); }
      else if (part && part !== 'trashed=false') return [400, { error: { message: 'Unknown search: ' + part } }];
    }
    const order = u.searchParams.get('orderBy') === 'createdTime' ? 'seq' : 'modified DESC, seq DESC';
    return [200, { files: store.all(`SELECT ${COLS} FROM files WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ?`, ...args, Math.min(1000, Number(u.searchParams.get('pageSize')) || 100)).map(view) }];
  }
  if (!id && method === 'POST') {
    const b = JSON.parse(req.payload), made = crypto.randomUUID().replace(/-/g, '');
    store.run('INSERT INTO files(id,seq,name,mime,parent,modified,sha,data) VALUES(?,(SELECT coalesce(max(seq),0)+1 FROM files),?,?,?,?,?,?)', made, b.name, b.mimeType || 'application/octet-stream', (b.parents || ['root'])[0], Date.now(), sha(''), Buffer.alloc(0));
    return [200, { id: made }];
  }
  const f = store.one(`SELECT ${COLS} FROM files WHERE id=?`, id);
  if (!f) return [404, { error: { message: 'File not found: ' + id } }];
  if (sub === 'revisions') {
    if (rev) { const r = store.one('SELECT data FROM revs WHERE file=? AND id=?', id, Number(rev)); return r ? [200, Buffer.from(r.data)] : [404, {}]; }
    return [200, { revisions: store.all('SELECT id,at FROM revs WHERE file=? ORDER BY id', id).map((r) => ({ id: String(r.id), modifiedTime: new Date(r.at).toISOString() })) }];
  }
  if (sub) return [501, { error: { message: 'Google Docs cannot be opened without Google' } }];
  if (method === 'GET') return [200, u.searchParams.get('alt') === 'media' ? Buffer.from(store.one('SELECT data FROM files WHERE id=?', id).data) : view(f)];
  if (method === 'DELETE') { store.run('DELETE FROM revs WHERE file=?', id); store.run('DELETE FROM files WHERE id=?', id); return [204, {}]; }
  if (method === 'PATCH' && u.pathname.startsWith('/upload/')) { store.write(id, bytes(req.payload)); return [200, { id }]; }
  if (method === 'PATCH') { const b = JSON.parse(req.payload); store.run('UPDATE files SET name=?, trashed=? WHERE id=?', b.name ?? f.name, Number(b.trashed ?? f.trashed), id); return [200, { id }]; }
  return [405, {}];
}

/**
 * Runs the engine source in its own context.
 *   fetchSync(method, url, headers, body, follow) -> { status, headers, body: Buffer }
 *   lock: Int32Array on shared memory that holds the number (`me`) of the thread that has the lock, so that a second thread waits as a second execution would at Google
 */
export function runEngine(source, store, { fetchSync, lock, me, local }) {
  const blob = (b, type, name) => ({ getBytes: () => signed(b), getDataAsString: () => b.toString('utf8'), setContentType(x) { return blob(b, x, name); }, getContentType: () => type, getName: () => name, _b: b });
  const fetch = (url, req = {}) => {
    const method = (req.method || 'get').toUpperCase(), u = new URL(url);
    const headers = Object.assign({}, req.headers); if (req.contentType) headers['content-type'] = req.contentType;
    let r;
    if (u.hostname === 'www.googleapis.com' && /^(\/upload)?\/drive\/v3\//.test(u.pathname)) r = drive(store, method, u, req);
    else if (/\.googleapis\.com$/.test(u.hostname) && u.hostname !== 'generativelanguage.googleapis.com') r = [501, { error: { message: 'This needs Google, and AXIOM runs without it here' } }];
    else if (u.origin === 'https://axiom.local') r = local(u.pathname, String(req.payload || ''));
    else { const x = fetchSync(method, url, headers, req.payload === undefined ? null : bytes(req.payload), req.followRedirects !== false); r = [x.status, x.body, x.headers]; }
    const b = Buffer.isBuffer(r[1]) ? r[1] : Buffer.from(typeof r[1] === 'string' ? r[1] : JSON.stringify(r[1] ?? {}));
    return { getResponseCode: () => r[0], getHeaders: () => r[2] || {}, getContentText: () => b.toString('utf8'), getBlob: () => blob(b, 'application/octet-stream') };
  };
  const prop = {
    getProperty: (k) => (store.one('SELECT v FROM props WHERE k=?', k) || { v: null }).v, setProperty: (k, v) => { store.run('INSERT INTO props VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, String(v)); },
    deleteProperty: (k) => { store.run('DELETE FROM props WHERE k=?', k); }, getKeys: () => store.all('SELECT k FROM props').map((x) => x.k), getProperties: () => Object.fromEntries(store.all('SELECT k,v FROM props').map((x) => [x.k, x.v])),
    setProperties: (o) => Object.entries(o).forEach(([k, v]) => prop.setProperty(k, v)),
  };
  const cache = {
    get: (k) => { const e = store.one('SELECT v,until FROM cache WHERE k=?', k); return e && e.until > Date.now() ? e.v : null; },
    put: (k, v, s) => { store.run('DELETE FROM cache WHERE until<?', Date.now()); store.run('INSERT INTO cache VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, until=excluded.until', k, String(v), Date.now() + s * 1000); },
  };
  const nap = new Int32Array(new SharedArrayBuffer(4));
  const context = vm.createContext({
    console, PropertiesService: { getScriptProperties: () => prop }, CacheService: { getScriptCache: () => cache },
    LockService: { getScriptLock: () => ({
      tryLock: (ms) => { const end = Date.now() + ms; for (let held; (held = Atomics.compareExchange(lock, 0, 0, me)) !== 0;) { if (Date.now() >= end) return false; Atomics.wait(lock, 0, held, Math.min(200, Math.max(1, end - Date.now()))); } return true; },
      releaseLock: () => { Atomics.store(lock, 0, 0); Atomics.notify(lock, 0); } }) },
    ScriptApp: { getOAuthToken: () => 'local', getProjectTriggers: () => [{ getHandlerFunction: () => 'onSchedule' }], deleteTrigger() {}, newTrigger: () => ({ timeBased: () => ({ everyMinutes: () => ({ create() {} }) }) }) },
    Utilities: {
      getUuid: () => crypto.randomUUID(), sleep: (ms) => { Atomics.wait(nap, 0, 0, ms); }, Charset: { UTF_8: 'utf8' }, DigestAlgorithm: { SHA_256: 'sha256', SHA_1: 'sha1' },
      computeDigest: (a, v) => signed(crypto.createHash(a).update(bytes(v)).digest()), computeHmacSha256Signature: (v, k) => signed(crypto.createHmac('sha256', k).update(v).digest()), computeRsaSha256Signature: (v, pem) => signed(crypto.sign('sha256', Buffer.from(v), pem)),
      base64Encode: (v) => bytes(v).toString('base64'), base64Decode: (s) => signed(Buffer.from(s, 'base64')), base64EncodeWebSafe: (v) => bytes(v).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
      newBlob: (b, type, name) => blob(bytes(b), type, name), zip: (l) => blob(zip(l.map((b) => [b.getName(), b._b])), 'application/zip'), unzip: (b) => unzip(b._b).map(([n, d]) => blob(d, 'application/octet-stream', n)),
    },
    UrlFetchApp: { fetch }, ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (t) => ({ text: t, setMimeType() { return this; } }) },
  });
  vm.runInContext(source, context, { filename: 'Engine.gs' });
  return vm.runInContext('Engine', context);
}
