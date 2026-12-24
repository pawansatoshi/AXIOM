// Google Drive is the system of record. Layout under "AI Autonomous Workspace":
//   state/state.json          tasks, schedules, approvals, projects, providers, usage (one file, so one atomic write)
//   memory/<project>.json     shared AI memory
//   checkpoints/<task>.json   every checkpoint of a task
//   logs/<day>.jsonl          execution and audit log
//   chats/<id>.json           conversations, and chats/index.json with their titles
//   datasets, research, reports, backups, projects, archive
const ROOT_NAME = 'AI Autonomous Workspace';
const FOLDERS = ['state', 'memory', 'checkpoints', 'logs', 'datasets', 'research', 'reports', 'backups', 'projects', 'archive', 'chats'];
const DRIVE = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const q = (s) => "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";

const Drive_ = {
  find(name, parent, mime) {
    const r = google('GET', DRIVE + '?' + query({
      q: 'name=' + q(name) + ' and trashed=false' + (parent ? ' and ' + q(parent) + ' in parents' : '') + (mime ? ' and mimeType=' + q(mime) : ''),
      fields: 'files(id,name)', orderBy: 'createdTime', pageSize: 2 }));
    return r.json.files[0] ? r.json.files[0].id : null;
  },
  mkdir(name, parent) {
    return Drive_.find(name, parent, FOLDER_MIME) ||
      google('POST', DRIVE + '?fields=id', { json: { name, mimeType: FOLDER_MIME, parents: parent ? [parent] : undefined } }).json.id;
  },
  /** Folder id by name, created on first use and remembered. */
  folder(name) {
    if (!FOLDERS.includes(name)) throw new AppError('bad_folder', 'Folder must be one of ' + FOLDERS.join(', '));
    const known = props().getProperty('dir:' + name);
    if (known) return known;
    let root = props().getProperty('dir:root');
    if (!root) { root = Drive_.mkdir(ROOT_NAME, null); props().setProperty('dir:root', root); }
    const made = Drive_.mkdir(name, root);
    props().setProperty('dir:' + name, made);
    return made;
  },
  create(folder, name, content, type, extra) {
    const meta = google('POST', DRIVE + '?fields=id', { json: Object.assign({ name, parents: [Drive_.folder(folder)], mimeType: type }, extra) }).json;
    try { Drive_.write(meta.id, content, type); } catch (e) { google('DELETE', DRIVE + '/' + meta.id, { allow: [404] }); throw e; }
    return meta.id;
  },
  write(id, content, type) { google('PATCH', UPLOAD + '/' + id + '?uploadType=media&fields=id', { body: content, type }); },
  read(id) { return google('GET', DRIVE + '/' + id + '?alt=media').text; },
  readBlob(id) { return google('GET', DRIVE + '/' + id + '?alt=media', { binary: true }).blob; },
  meta(id) { return google('GET', DRIVE + '/' + id + '?fields=id,name,mimeType,size,parents,modifiedTime,sha256Checksum,trashed,webViewLink').json; },
  list(folder, limit, namePart) {
    return google('GET', DRIVE + '?' + query({
      q: q(Drive_.folder(folder)) + ' in parents and trashed=false' + (namePart ? ' and name contains ' + q(namePart) : ''),
      fields: 'files(id,name,mimeType,size,modifiedTime,webViewLink)', orderBy: 'modifiedTime desc', pageSize: limit || 50 })).json.files;
  },
  /** Used share of the owner's whole Google storage, or null when Google does not say. */
  used() {
    const q = google('GET', 'https://www.googleapis.com/drive/v3/about?fields=storageQuota').json.storageQuota || {};
    return Number(q.limit) ? Number(q.usage) / Number(q.limit) : null;
  },
  trash(id) { google('PATCH', DRIVE + '/' + id, { json: { trashed: true }, allow: [404] }); },
};

const JSON_TYPE = 'application/json';
/** JSON documents by path ("memory/alpha"). */
const Docs_ = {
  id(path) {
    const known = props().getProperty('doc:' + path);
    if (known) return known;
    const cut = path.indexOf('/');
    const found = Drive_.find(path.slice(cut + 1) + '.json', Drive_.folder(path.slice(0, cut)));
    if (found) Docs_.remember(path, found);
    return found;
  },
  /** Script Properties hold 500 KB, so only long-lived documents are remembered. */
  remember(path, id) { if (/^((state|memory)\/|chats\/index$)/.test(path)) props().setProperty('doc:' + path, id); },
  read(path, fallback) {
    const id = Docs_.id(path);
    if (!id) return fallback;
    const raw = Drive_.read(id);
    try { return JSON.parse(raw); } catch (e) { return Docs_.recover(path, id); }
  },
  write(path, value) {
    const id = Docs_.id(path);
    if (id) return Drive_.write(id, JSON.stringify(value), JSON_TYPE);
    const cut = path.indexOf('/');
    Docs_.remember(path, Drive_.create(path.slice(0, cut), path.slice(cut + 1) + '.json', JSON.stringify(value), JSON_TYPE));
  },
  /** A damaged document falls back to its newest readable Drive revision. */
  recover(path, id) {
    const revs = google('GET', DRIVE + '/' + id + '/revisions?pageSize=200&fields=revisions(id,modifiedTime)').json.revisions.reverse();
    for (const r of revs.slice(0, 20)) {
      try {
        const v = JSON.parse(google('GET', DRIVE + '/' + id + '/revisions/' + r.id + '?alt=media').text);
        log('system', 'document_recovered', path, 'ok', 'restored revision from ' + r.modifiedTime);
        return v;
      } catch (e) { /* try an older one */ }
    }
    throw new AppError('state_damaged', path + ' is unreadable and no revision could be recovered. Restore it from backups.');
  },
};

function withLock(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(28000)) throw new AppError('busy', 'The workspace is busy, try again');
  try { return fn(); } finally { lock.releaseLock(); }
}
const emptyState = () => ({ v: 3, estop: null, tasks: {}, schedules: {}, approvals: {}, projects: {}, providers: {}, usage: {}, backups: [] });
const readState = () => Object.assign(emptyState(), Docs_.read('state/state', {}));
/** Runs fn(state) under the script lock and saves the result in one write. Keep slow calls outside. */
function tx(fn) {
  return withLock(() => {
    const s = readState();
    const before = JSON.stringify(s);
    const out = fn(s);
    if (JSON.stringify(s) !== before) Docs_.write('state/state', s);
    props().setProperty('due', String(nextDue(s)));
    return out;
  });
}

// ---- execution and audit log, buffered and written once per run ----
let logBuffer = [];
function log(actor, action, target, outcome, detail) {
  logBuffer.push(JSON.stringify({ ts: iso(), actor, action, target: clip(target || '', 200), outcome: outcome || 'ok', detail: redact(clip(detail || '', 600)) }));
}
function flushLog() {
  if (!logBuffer.length) return;
  const lines = logBuffer.join('\n') + '\n';
  logBuffer = [];
  withLock(() => {
    const name = today() + '.jsonl';
    const key = 'log:' + today();
    let id = props().getProperty(key) || Drive_.find(name, Drive_.folder('logs'));
    if (id) Drive_.write(id, Drive_.read(id) + lines, 'application/x-ndjson');
    else id = Drive_.create('logs', name, lines, 'application/x-ndjson');
    if (props().getProperty(key) !== id) {
      props().getKeys().filter((k) => k.startsWith('log:')).forEach((k) => props().deleteProperty(k));
      props().setProperty(key, id);
    }
  });
}
function readLog(dayName, limit) {
  const id = Drive_.find((dayName || today()) + '.jsonl', Drive_.folder('logs'));
  return id ? Drive_.read(id).trim().split('\n').slice(-(limit || 100)).map((l) => JSON.parse(l)).reverse() : [];
}
