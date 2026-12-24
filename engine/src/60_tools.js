// Tool handlers. Permission, validation, stop and approval checks happen once, in call().
const TOOL_INDEX = {};
TOOLS.forEach((t) => { if (!t.service && t.name !== 'connection_status') TOOL_INDEX[t.name] = t; }); // the gateway runs those itself

const memKey = (project) => 'memory/' + (project || 'shared');
/** Tasks that came from a chat are the owner's. The engine's own calls have no ctx. */
const maySee = (t, ctx) => !t.private || !ctx || ctx.who.role === 'owner';
const OWNER_FOLDERS = ['chats', 'state', 'checkpoints', 'archive', 'backups'];
const taskView = (t) => ({ id: t.id, kind: t.kind, title: t.title, project: t.project, status: t.status, priority: t.priority, created_by: t.by, attempts: t.attempts, max_attempts: t.max,
  next_run: ACTIVE.includes(t.status) ? iso(t.after) : null, worker: t.lease ? t.lease.owner : null, lease_until: t.lease ? iso(t.lease.until) : null, checkpoint: t.seq, error: t.error, ai_tokens: t.tokens, team: t.team, created: iso(t.created), updated: iso(t.updated) });
/** Only files inside the workspace folders are reachable, and state files are not writable through file tools. */
function workspaceFile(id, folders) {
  const m = Drive_.meta(id);
  const name = folders.find((f) => props().getProperty('dir:' + f) && (m.parents || []).includes(props().getProperty('dir:' + f)));
  if (!name || m.trashed) throw new AppError('not_found', 'No such file in the workspace folders');
  return Object.assign(m, { folder: name });
}
const RIGHTS = Object.keys(PERMISSIONS).filter((k) => k.startsWith('can_'));
const PERMISSION_NAMES = { can_code: 'coding by the background AI', can_branch: 'branches and commits', can_pr: 'pull requests', can_deploy: 'deployments' };
const mayUse = (who, repo) => who.role === 'owner' || who.repos.includes('*') || who.repos.some((r) => r.toLowerCase() === repo.toLowerCase());
/** Version 1.0 had one switch for branches and pull requests. */
function upgradeProjects(s) {
  Object.values(s.projects).forEach((p) => { if (p.can_write === undefined) return; p.can_branch = p.can_pr = !!p.can_write; p.can_code = p.can_deploy = false; delete p.can_write; });
  // Imported repositories were not backed up at first, and one of them could block the others. Both start a new backup.
  const v = s.v || 1;
  if (v < 3) {
    if (v < 2) Object.values(s.projects).forEach((p) => { if (p.github_id) p.backup = true; });
    s.schedules['repo-backup'].next = Math.min(s.schedules['repo-backup'].next, now());
    s.v = 3;
  }
}
/** A repository must belong to a project. `needs` lists the permissions the owner must have given it, and the caller must be allowed on it. */
function requireRepo(repo, needs, who) {
  const p = Object.values(readState().projects).find((x) => x.repo && x.repo.toLowerCase() === repo.toLowerCase());
  if (!p || p.hidden) throw new AppError('forbidden', repo + ' is not onboarded. The owner can add it in the dashboard.');
  const missing = (needs || []).find((n) => !p[n]);
  if (missing) throw new AppError('forbidden', repo + ' does not allow ' + PERMISSION_NAMES[missing] + '. The owner can change this in project "' + p.id + '".');
  if (!mayUse(who, repo)) throw new AppError('forbidden', 'This identity has no access to ' + repo);
}

const TOOL = {
  status() {
    const s = readState();
    const tasks = {};
    Object.values(s.tasks).forEach((t) => { tasks[t.status] = (tasks[t.status] || 0) + 1; });
    const hb = JSON.parse(props().getProperty('heartbeat') || 'null');
    const trigger = Number(props().getProperty('trigger_at') || 0);
    return { ok: true, engine: VERSION, time: iso(), emergency_stop: s.estop, storage: 'Google Drive', compute: 'Google Apps Script',
      scheduler: { last_run: hb && iso(hb.at), last_run_by: hb && hb.source, last_ms: hb && hb.ms, last_trigger_run: trigger ? iso(trigger) : null, healthy: trigger > now() - 15 * 60000, waiting_for_first_run: !trigger, repositories_synced: props().getProperty('repos_synced'), runtime_today_min: Math.round(Number(props().getProperty('runtime:' + today()) || 0) / 6000) / 10, runtime_limit_min: 90 },
      tasks, approvals_waiting: Object.values(s.approvals).filter((a) => a.status === 'pending').length,
      projects: Object.keys(s.projects).length, backups: s.backups.length, last_backup: s.backups.length ? s.backups[s.backups.length - 1].created : null,
      connections: { google_drive: true, github_app: connected('github_app'), telegram: connected('telegram') && !!credential('telegram').chat, gemini: connected('gemini'), groq: connected('groq'), openrouter: connected('openrouter') } };
  },
  capabilities() {
    const s = readState();
    return { roles: Object.keys(TEAM_ROLES).map((id) => ({ id, name: TEAM_ROLES[id].name, chief: TEAM_ROLES[id].chief, duty: TEAM_ROLES[id].duty })), task_kinds: INTERNAL_KINDS.filter((k) => k !== 'tool_call').concat('external'), drive_folders: FOLDERS.filter((f) => f !== 'chats'), providers: Object.keys(PROVIDERS).map((id) => providerState(s, id)), never_available: PAID_ONLY, connections: TOOL.status().connections };
  },
  search(a, ctx) {
    const words = a.query.toLowerCase().split(/\s+/).filter(Boolean);
    const hit = (x) => { const l = x.toLowerCase(); return words.every((w) => l.includes(w)); };
    const s = readState();
    const out = [];
    Object.values(s.projects).forEach((p) => { if (hit([p.id, p.name, p.repo, p.instructions].join(' '))) out.push({ id: 'project:' + p.id, title: p.name, text: clip(p.instructions, 200) }); });
    Drive_.list('memory', 200).filter((f) => /\.json$/.test(f.name)).forEach((f) => {
      const m = Docs_.read('memory/' + f.name.slice(0, -5), {});
      Object.keys(m).forEach((k) => { if (hit(k + ' ' + m[k].value)) out.push({ id: 'memory:' + f.name.slice(0, -5) + ':' + k, title: k, text: clip(m[k].value, 200) }); });
    });
    Object.values(s.tasks).sort((x, y) => y.created - x.created).forEach((t) => { if (maySee(t, ctx) && hit([t.id, t.title, t.kind, t.result || ''].join(' '))) out.push({ id: 'task:' + t.id, title: t.title, text: t.status }); });
    google('GET', DRIVE + '?' + query({ q: words.map((w) => 'fullText contains ' + q(w)).join(' and ') + " and trashed=false and mimeType!='" + FOLDER_MIME + "'", fields: 'files(id,name,webViewLink,parents)', pageSize: 20 })).json.files
      .filter((f) => ['datasets', 'research', 'reports', 'projects', 'archive'].some((d) => (f.parents || []).includes(props().getProperty('dir:' + d))))
      .forEach((f) => out.push({ id: 'file:' + f.id, title: f.name, url: f.webViewLink }));
    return { results: out.slice(0, 40) };
  },
  fetch(a, ctx) {
    const [kind, one, ...rest] = a.id.split(':');
    if (kind === 'project') { const p = readState().projects[one]; if (p) return { id: a.id, title: p.name, text: JSON.stringify(p) }; }
    if (kind === 'memory') { const v = Docs_.read('memory/' + one.replace(/[^a-z0-9-]/g, ''), {})[rest.join(':')]; if (v) return { id: a.id, title: rest.join(':'), text: v.value, metadata: { author: v.author, updated: v.updated, version: v.version } }; }
    if (kind === 'task') { const t = TOOL.task_get({ id: one }, ctx); return { id: a.id, title: t.title, text: JSON.stringify(t) }; }
    if (kind === 'file') { const f = call('drive_read', { id: one }, ctx.who, ctx); return { id: a.id, title: f.name, text: f.content, url: f.url }; }
    throw new AppError('not_found', 'Nothing found for ' + clip(a.id, 80));
  },
  log_read: (a) => { flushLog(); return { day: a.day || today(), entries: readLog(a.day, a.limit) }; },
  emergency_stop(a, ctx) {
    // The flag comes first: it needs no lock, so a stop works even while the state file is busy.
    props().setProperty('estop', iso());
    tx((s) => { s.estop = { at: iso(), by: ctx.who.name, reason: a.reason || '' }; });
    tell('🛑 Emergency stop by ' + ctx.who.name + (a.reason ? ': ' + a.reason : ''));
    return { stopped: true };
  },
  emergency_resume() { tx((s) => { s.estop = null; }); props().deleteProperty('estop'); tell('▶️ Work resumed'); return { stopped: false }; },

  project_list(a, ctx) {
    const words = (a.query || '').toLowerCase().split(/\s+/).filter(Boolean);
    const owner = ctx.who.role === 'owner';
    const found = Object.values(readState().projects).filter((p) => (owner || !p.hidden) && (!p.repo || mayUse(ctx.who, p.repo)) &&
      words.every((w) => [p.id, p.name, p.repo, p.description].join(' ').toLowerCase().includes(w)));
    // Agents get short rows, so that a long list fits into a model's context.
    return { count: found.length, projects: owner ? found : found.map((p) => {
      const o = { id: p.id, repo: p.repo, private: !!p.private, allowed: ['read'].concat(RIGHTS.filter((k) => p[k]).map((k) => k.slice(4))).join(' '), public_ai: !!p.public_ai, backup: !!p.backup };
      if (p.name !== p.id && (!p.repo || p.name !== p.repo.split('/')[1])) o.name = p.name;
      if (p.instructions) o.instructions = p.instructions;
      if (p.archived) o.archived = true;
      if (p.unreachable) o.unreachable = true;
      if (words.length && p.description) o.description = p.description;
      return o;
    }) };
  },
  project_bulk(a) {
    return tx((s) => {
      const change = {};
      Object.keys(PERMISSIONS).forEach((k) => { if (a[k] !== undefined) change[k] = a[k]; });
      const found = a.ids.filter((id) => s.projects[id]);
      if (!found.length || !Object.keys(change).length) throw new AppError('invalid_arguments', 'Choose projects and at least one change');
      found.forEach((id) => Object.assign(s.projects[id], change, { updated: iso() }));
      return { changed: found.length, unknown: a.ids.filter((id) => !s.projects[id]) };
    });
  },
  github_sync: () => syncRepos(),
  project_save(a) {
    return tx((s) => {
      const old = s.projects[a.id];
      if (a.repo && Object.values(s.projects).some((p) => p.id !== a.id && p.repo && p.repo.toLowerCase() === a.repo.toLowerCase())) throw new AppError('conflict', 'Another project already uses ' + a.repo);
      const p = s.projects[a.id] = Object.assign({ name: a.id, repo: null, instructions: '', can_code: false, can_branch: false, can_pr: false, can_deploy: false, public_ai: false, backup: false, created: iso() }, old, a, { updated: iso() });
      // Permission belongs to the repository it was given for.
      if (old && a.repo && old.repo && a.repo !== old.repo) { delete p.github_id; RIGHTS.forEach((k) => { if (a[k] === undefined) p[k] = false; }); }
      return p;
    });
  },

  task_create(a, ctx) { const r = tx((s) => addTask(s, ctx.who, a)); return Object.assign(taskView(r.task), { created: r.created }); },
  task_list(a, ctx) { return { tasks: Object.values(readState().tasks).filter((t) => maySee(t, ctx) && (!a.status || t.status === a.status) && (!a.project || t.project === a.project)).sort((x, y) => y.created - x.created).slice(0, a.limit || 50).map(taskView) }; },
  task_get(a, ctx) {
    let t = readState().tasks[a.id];
    if (!t) for (const f of Drive_.list('archive', 24, 'tasks-')) { t = JSON.parse(Drive_.read(f.id))[a.id]; if (t) break; }
    if (!t || !maySee(t, ctx)) throw new AppError('not_found', 'No task ' + a.id);
    return Object.assign(taskView(t), { input: t.input, result: t.result, checkpoints: readCheckpoints(a.id).slice(-10) });
  },
  task_claim(a, ctx) {
    const t = tx((s) => {
      recoverLeases(s);
      let x;
      if (a.id) {
        x = mustTask(s, a.id);
        if (x.kind === 'tool_call' || !ready(x)) throw new AppError('conflict', 'Task ' + a.id + ' cannot be claimed now, it is ' + x.status);
      } else x = Object.values(s.tasks).filter((y) => y.kind === 'external' && ready(y) && (!a.project || y.project === a.project)).sort(byPriority)[0];
      return x ? start(s, x, ctx.who.name, a.lease_seconds || 900) : null;
    });
    if (!t) return { task: null, message: 'No external task is waiting' };
    const project = t.project && readState().projects[t.project];
    return { task: Object.assign(taskView(t), { input: t.input }), lease: t.lease.token, checkpoint: lastCheckpoint(t.id), project_instructions: project ? project.instructions : null };
  },
  task_checkpoint: (a, ctx) => saveCheckpoint(a.id, a.lease, ctx.who.name, a.summary, a.state),
  task_handover(a, ctx) {
    if (a.note) saveCheckpoint(a.id, a.lease, ctx.who.name, 'Handover: ' + a.note, (lastCheckpoint(a.id) || {}).state);
    const t = tx((s) => { const x = mustLease(s, a.id, a.lease); Object.assign(x, { status: 'queued', lease: null, attempts: Math.max(0, x.attempts - 1), after: now(), updated: now() }); return x; });
    return taskView(t);
  },
  task_finish(a) { const t = settle(a.id, a.lease, a.ok ? { status: 'done', result: a.result || 'ok', error: null } : { status: 'failed', error: a.result || 'failed' }); tell((a.ok ? '✅ ' : '❌ ') + t.title); return taskView(t); },
  task_cancel(a) {
    return taskView(tx((s) => {
      const t = mustTask(s, a.id);
      if (!ACTIVE.includes(t.status)) throw new AppError('conflict', 'The task is already ' + t.status);
      Object.values(s.approvals).forEach((x) => { if (x.task === t.id && x.status === 'pending') x.status = 'denied'; });
      return Object.assign(t, { status: 'cancelled', lease: null, updated: now() });
    }));
  },
  task_retry(a) {
    return taskView(tx((s) => {
      const t = mustTask(s, a.id);
      if (ACTIVE.includes(t.status) || t.status === 'done' || t.kind === 'tool_call') throw new AppError('conflict', 'A task that is ' + t.status + ' cannot be retried');
      return Object.assign(t, { status: 'queued', attempts: 0, after: now(), error: null, updated: now(), spent_before: t.tokens || 0 });
    }));
  },
  schedule_list: () => ({ schedules: Object.entries(readState().schedules).map(([id, c]) => ({ id, kind: c.kind, title: c.title, project: c.project, every_minutes: c.every, enabled: c.enabled, next_run: iso(c.next), last_run: c.last ? iso(c.last) : null })) }),
  schedule_save(a, ctx) {
    return tx((s) => {
      const old = s.schedules[a.id];
      if (!old && (!a.kind || !a.every_minutes)) throw new AppError('invalid_arguments', 'A new schedule needs kind and every_minutes');
      if (a.project && !s.projects[a.project]) throw new AppError('not_found', 'No project "' + a.project + '"');
      const c = s.schedules[a.id] = Object.assign({ title: a.id, input: {}, project: null, enabled: true, last: null, next: now() }, old);
      ['kind', 'title', 'input', 'project', 'enabled'].forEach((k) => { if (a[k] !== undefined) c[k] = a[k]; });
      if (!old || ctx.who.role !== 'owner') Object.assign(c, { role: ctx.who.role, repos: ctx.who.repos });
      if (a.every_minutes) { c.every = a.every_minutes; if (old) c.next = Math.min(c.next, now() + c.every * 60000); }
      return { id: a.id, every_minutes: c.every, enabled: c.enabled, next_run: iso(c.next) };
    });
  },

  memory_save(a, ctx) {
    return withLock(() => {
      const m = Docs_.read(memKey(a.project), {});
      const old = Object.prototype.hasOwnProperty.call(m, a.key) ? m[a.key] : null;
      if (a.version !== undefined && a.version !== (old ? old.version : 0)) throw new AppError('conflict', 'The current version is ' + (old ? old.version : 0) + '. Read it again before saving.');
      m[a.key] = { value: redact(a.value), author: ctx.who.name, updated: iso(), version: (old ? old.version : 0) + 1 };
      const next = JSON.parse(JSON.stringify(m));
      if (JSON.stringify(next).length > 3e6) throw new AppError('too_large', 'This project\'s memory is full (3 MB). Save long text with drive_save.');
      Docs_.write(memKey(a.project), next);
      return { key: a.key, version: m[a.key].version };
    });
  },
  memory_read(a) {
    const m = Docs_.read(memKey(a.project), {});
    if (!a.key) return { project: a.project || 'shared', entries: Object.keys(m).map((k) => ({ key: k, value: clip(m[k].value, 1000), author: m[k].author, updated: m[k].updated, version: m[k].version })) };
    if (!Object.prototype.hasOwnProperty.call(m, a.key)) throw new AppError('not_found', 'No memory with key "' + clip(a.key, 80) + '"');
    return Object.assign({ key: a.key }, m[a.key]);
  },
  memory_delete: (a) => withLock(() => { const m = Docs_.read(memKey(a.project), {}); if (!Object.prototype.hasOwnProperty.call(m, a.key)) throw new AppError('not_found', 'No such key'); delete m[a.key]; Docs_.write(memKey(a.project), m); return { deleted: a.key }; }),

  drive_list: (a) => ({ folder: a.folder, files: Drive_.list(a.folder, a.limit, a.name) }),
  drive_read(a, ctx) {
    // The state files and backups hold private tasks too, so only the owner reads them as files.
    const m = workspaceFile(a.id, FOLDERS.filter((f) => f !== 'chats' && (!ctx || ctx.who.role === 'owner' || !OWNER_FOLDERS.includes(f))));
    const base = DRIVE + '/' + a.id;
    const text = /^application\/vnd\.google-apps\.(document|presentation)$/.test(m.mimeType) ? google('GET', base + '/export?mimeType=text/plain').text
      : m.mimeType === 'application/vnd.google-apps.spreadsheet' ? google('GET', base + '/export?mimeType=text/csv').text
      : Number(m.size) > 5e6 ? null : Drive_.read(a.id);
    if (text === null) throw new AppError('too_large', 'The file is larger than 5 MB. Open it in Drive: ' + m.webViewLink);
    return { id: a.id, name: m.name, folder: m.folder, type: m.mimeType, url: m.webViewLink, content: clip(text, a.max_chars || 50000) };
  },
  drive_save(a) {
    const type = a.type || 'text/plain';
    if (/google-apps/.test(type)) throw new AppError('invalid_arguments', 'Use doc_create for Google Docs and Sheets');
    if (a.id) {
      if (workspaceFile(a.id, ['datasets', 'research', 'reports', 'projects']).mimeType.includes('google-apps')) throw new AppError('invalid_arguments', 'Google Docs and Sheets cannot be replaced with text');
      Drive_.write(a.id, a.content, type);
      google('PATCH', DRIVE + '/' + a.id, { json: { name: a.name } });
      return { id: a.id, replaced: true };
    }
    const id = Drive_.create(a.folder, a.name, a.content, type);
    return { id, url: Drive_.meta(id).webViewLink };
  },
  drive_trash(a) { const m = workspaceFile(a.id, ['datasets', 'research', 'reports', 'projects']); Drive_.trash(a.id); return { trashed: m.name }; },
  doc_create(a) {
    const type = 'application/vnd.google-apps.' + a.kind;
    if (a.id && workspaceFile(a.id, ['datasets', 'research', 'reports', 'projects']).mimeType !== type) throw new AppError('invalid_arguments', 'That file is not a ' + a.kind);
    const [body, from] = a.kind === 'document' ? [a.content, /^\s*</.test(a.content) ? 'text/html' : 'text/plain'] : a.kind === 'spreadsheet' ? [a.content, 'text/csv'] : [slidesFile(a.content), PPTX];
    const id = a.id || google('POST', DRIVE + '?fields=id', { json: { name: a.name, mimeType: type, parents: [Drive_.folder(a.folder || 'reports')] } }).json.id;
    try { Drive_.write(id, body, from); } catch (e) { if (!a.id) Drive_.trash(id); throw e; }
    if (a.id) google('PATCH', DRIVE + '/' + id, { json: { name: a.name } });
    return { id, url: Drive_.meta(id).webViewLink };
  },

  backup_list: () => ({ backups: readState().backups.slice().reverse() }),
  backup_verify(a) { const { b } = readBackup(a.id); return { id: b.id, kind: b.kind, source: b.source, sha256: b.sha256, intact: true }; },
  backup_restore: (a) => restoreBackup(a.id),

  cloud_overview(a) {
    if (a.project_id) {
      const r = cloudOverview(a.project_id);
      const known = (props().getProperty('cloud_projects') || '').split(',').filter(Boolean);
      if (!known.includes(a.project_id)) props().setProperty('cloud_projects', known.concat(a.project_id).join(','));
      return r;
    }
    return cloudOverview();
  },
  calendar_list(a) {
    const r = google('GET', 'https://www.googleapis.com/calendar/v3/calendars/primary/events?' + query({ timeMin: iso(), timeMax: iso(now() + (a.days || 7) * 864e5), singleEvents: true, orderBy: 'startTime', maxResults: 100 })).json;
    return { events: (r.items || []).map((e) => ({ id: e.id, title: e.summary, start: e.start.dateTime || e.start.date, end: e.end.dateTime || e.end.date, location: e.location })) };
  },
  calendar_create: (a) => { const e = google('POST', 'https://www.googleapis.com/calendar/v3/calendars/primary/events', { json: { summary: a.title, description: a.description, start: { dateTime: a.start }, end: { dateTime: a.end } } }).json; return { id: e.id, url: e.htmlLink }; },
  tasks_list: () => ({ tasks: (google('GET', 'https://tasks.googleapis.com/tasks/v1/lists/@default/tasks?showCompleted=false&maxResults=100').json.items || []).map((t) => ({ title: t.title, notes: t.notes, due: t.due })) }),
  contacts_search: (a) => ({ contacts: (google('GET', 'https://people.googleapis.com/v1/people:searchContacts?' + query({ query: a.query, readMask: 'names,emailAddresses,phoneNumbers', pageSize: 10 })).json.results || []).map(({ person: p }) => ({ name: ((p.names || [])[0] || {}).displayName, emails: (p.emailAddresses || []).map((e) => e.value), phones: (p.phoneNumbers || []).map((e) => e.value) })) }),

  github_repos(_a, ctx) {
    const projects = Object.values(readState().projects);
    return { repositories: listRepos().filter((r) => mayUse(ctx.who, r.repo)).map((r) => { const p = projects.find((x) => x.repo && x.repo.toLowerCase() === r.repo.toLowerCase()); return Object.assign(r, { project: p ? p.id : null }); }) };
  },
  github_tree(a) {
    const r = gh('GET', a.repo, '/git/trees/' + ghPath(a.ref || defaultBranch(a.repo)) + '?recursive=1').json;
    const files = r.tree.filter((x) => x.type === 'blob' && (!a.path || x.path.startsWith(a.path)));
    return { files: files.slice(0, 1500).map((x) => ({ path: x.path, size: x.size })), total: files.length, truncated: r.truncated || files.length > 1500 };
  },
  github_read(a) {
    const r = gh('GET', a.repo, '/contents/' + (a.path === '.' ? '' : ghPath(a.path)) + (a.ref ? '?ref=' + encodeURIComponent(a.ref) : '')).json;
    if (Array.isArray(r)) return { path: a.path, entries: r.map((x) => ({ path: x.path, type: x.type, size: x.size })) };
    if (r.encoding !== 'base64') throw new AppError('too_large', 'The file is larger than 1 MB');
    return { path: r.path, sha: r.sha, size: r.size, content: clip(Utilities.newBlob(Utilities.base64Decode(r.content.replace(/\s/g, ''))).getDataAsString('UTF-8'), 200000) };
  },
  github_search(a) {
    // Qualifiers in the query could point the search at another repository.
    const words = a.query.replace(/\b(repo|org|user):\S*/gi, ' ');
    const r = ghRaw('GET', '/search/code?per_page=30&q=' + encodeURIComponent(words + ' repo:' + a.repo), repoToken(a.repo, false)).json;
    return { total: r.total_count, results: r.items.filter((x) => x.repository.full_name.toLowerCase() === a.repo.toLowerCase()).map((x) => ({ path: x.path, url: x.html_url })) };
  },
  github_commit: (a) => commitFiles(a.repo, a.branch, a.message, a.files),
  github_pr_open(a) { const p = gh('POST', a.repo, '/pulls', { json: { title: a.title, body: a.body || '', head: a.head, base: a.base || defaultBranch(a.repo), draft: !!a.draft } }).json; return { number: p.number, url: p.html_url }; },
  github_prs(a) {
    if (!a.number) return { pull_requests: gh('GET', a.repo, '/pulls?state=open&per_page=50').json.map((p) => ({ number: p.number, title: p.title, author: p.user.login, head: p.head.ref, base: p.base.ref, draft: p.draft, updated: p.updated_at, url: p.html_url })) };
    const p = gh('GET', a.repo, '/pulls/' + a.number).json;
    const files = gh('GET', a.repo, '/pulls/' + a.number + '/files?per_page=100').json;
    return { number: p.number, title: p.title, body: clip(p.body || '', 5000), state: p.state, merged: p.merged, mergeable: p.mergeable, head: p.head.ref, head_sha: p.head.sha, base: p.base.ref, url: p.html_url, checks: checksOf(a.repo, p.head.sha),
      files: files.map((f) => ({ path: f.filename, status: f.status, additions: f.additions, deletions: f.deletions, patch: clip(f.patch || '', 4000) })) };
  },
  github_review: (a) => ({ url: gh('POST', a.repo, '/pulls/' + a.number + '/reviews', { json: { event: 'COMMENT', body: a.body } }).json.html_url }),
  github_merge(a) {
    const bad = checksOf(a.repo, a.sha).filter((c) => !['success', 'neutral', 'skipped'].includes(c.conclusion));
    if (bad.length) throw new AppError('conflict', 'Checks have not passed: ' + bad.map((c) => c.name).join(', '));
    return { merged: gh('PUT', a.repo, '/pulls/' + a.number + '/merge', { json: { sha: a.sha, merge_method: 'squash' } }).json.merged };
  },
  github_runs(a) {
    if (!a.run_id) return { runs: gh('GET', a.repo, '/actions/runs?per_page=20').json.workflow_runs.map((r) => ({ id: r.id, name: r.name, branch: r.head_branch, event: r.event, status: r.status, conclusion: r.conclusion, created: r.created_at, url: r.html_url })) };
    const jobs = gh('GET', a.repo, '/actions/runs/' + a.run_id + '/jobs?per_page=50').json.jobs;
    return { jobs: jobs.map((j) => {
      const out = { id: j.id, name: j.name, status: j.status, conclusion: j.conclusion, failed_steps: (j.steps || []).filter((x) => x.conclusion === 'failure').map((x) => x.name) };
      if (j.conclusion === 'failure') out.log_tail = attempt(() => { const r = gh('GET', a.repo, '/actions/jobs/' + j.id + '/logs', { follow: false }); const to = r.headers.Location || r.headers.location; return to ? redact(UrlFetchApp.fetch(to, { muteHttpExceptions: true }).getContentText().slice(-6000)) : ''; });
      return out;
    }) };
  },
  github_dispatch(a) { gh('POST', a.repo, '/actions/workflows/' + a.workflow + '/dispatches', { json: { ref: a.ref || defaultBranch(a.repo), inputs: a.inputs || {} } }); return { started: a.workflow }; },

  ai_ask: (a) => askAI([{ role: 'user', content: a.prompt }], { tier: a.tier, cache: true, maxTokens: 3000, privacy: promptPrivacy(a.privacy, a.project) }),
  provider_list() { const s = readState(); return { providers: Object.keys(PROVIDERS).map((id) => providerState(s, id)), never_available: PAID_ONLY, privacy_routing: true }; },
  provider_set(a) {
    return tx((s) => {
      const c = s.providers[a.id] = Object.assign({}, s.providers[a.id]);
      if (a.no_billing_confirmed !== undefined) c.confirmed = a.no_billing_confirmed ? iso() : null;
      if (a.daily_requests !== undefined) c.requests = a.daily_requests;
      if (a.enabled !== undefined) c.enabled = a.enabled;
      if (a.private_work && !PROVIDERS[a.id].mayBePrivate) throw new AppError('forbidden', PROVIDERS[a.id].confidential ? 'This provider is already approved for private work' : 'The terms of this provider do not protect private work');
      if (a.private_work !== undefined) c.private_ok = a.private_work ? iso() : null;
      if (c.enabled && PROVIDERS[a.id].needsKey && !c.confirmed) throw new AppError('zero_cost_policy', 'Confirm first that the account behind this key has no billing');
      // Work that waits for free AI tries again at once, now that there may be one more provider.
      if (a.enabled || a.private_work) Object.values(s.tasks).forEach((t) => { if (t.status === 'paused') t.after = Math.min(t.after, now()); });
      return providerState(s, a.id);
    });
  },
  approval_list: (a) => ({ approvals: Object.values(readState().approvals).filter((x) => a.all || x.status === 'pending').sort((x, y) => (x.created < y.created ? 1 : -1)).slice(0, 100) }),
  approval_decide: (a) => decide(a.id, a.approve, 'dashboard'),
  notify(a, ctx) { if (!connected('telegram')) throw new AppError('not_connected', 'Telegram is not connected yet'); return { sent: tell(ctx.who.name + ': ' + a.text) }; },
  connector_set(a) {
    const v = a.value;
    const need = { github_app: ['id', 'pem', 'slug'], telegram: ['token'], gemini: ['key'], groq: ['key'], openrouter: ['key'] }[a.name] || ['url', 'key', 'model'];
    need.forEach((k) => { if (!v[k] || typeof v[k] !== 'string') throw new AppError('invalid_arguments', a.name + ' needs ' + need.join(', ')); });
    const old = props().getProperty('cred:' + a.name);
    const put = {};
    if (PROVIDERS[a.name] && PROVIDERS[a.name].own) Object.assign(v, ownEndpoint(v));
    need.concat(a.name === 'telegram' ? ['chat', 'pair'] : []).forEach((k) => { if (v[k]) put[k] = v[k]; });
    props().setProperty('cred:' + a.name, JSON.stringify(put));
    try {
      if (a.name === 'telegram') return { connected: true, bot: telegram('getMe').username };
      if (a.name === 'github_app') {
        const app = ghRaw('GET', '/app', appJwt()).json.slug;
        tx((s) => { ensureSchedules(s); s.schedules['repo-sync'].next = now(); });
        return { connected: true, app };
      }
      if (a.name === 'gemini' && http('GET', 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', { headers: { 'x-goog-api-key': v.key } }).status !== 200) throw new AppError('invalid_arguments', 'Google did not accept this Gemini key');
      if (a.name === 'groq' && http('GET', 'https://api.groq.com/openai/v1/models', { headers: { Authorization: 'Bearer ' + v.key } }).status !== 200) throw new AppError('invalid_arguments', 'Groq did not accept this key');
      // A new key or address starts without the old errors, and without the old permission for private work.
      if (PROVIDERS[a.name]) tx((s) => { const c = s.providers[a.name]; if (c) { delete c.blocked; delete c.error; delete c.private_ok; } });
      return { connected: true };
    } catch (e) { if (old) props().setProperty('cred:' + a.name, old); else props().deleteProperty('cred:' + a.name); throw e; }
  },
  connector_remove(a) { props().deleteProperty('cred:' + a.name); return { removed: a.name }; },
};
function checksOf(repo, sha) { return gh('GET', repo, '/commits/' + sha + '/check-runs?per_page=100').json.check_runs.map((c) => ({ name: c.name, status: c.status, conclusion: c.conclusion || c.status })); }

// ---- approvals: bound to the exact arguments, single use, valid for three days ----
function requestApproval(t, args, who, taskId) {
  const hash = sha256(t.name + JSON.stringify(args));
  const r = tx((s) => {
    Object.values(s.approvals).forEach((a) => { if (a.status === 'pending' && new Date(a.expires).getTime() < now()) a.status = 'expired'; });
    const ids = Object.keys(s.approvals);
    if (ids.length > 300) ids.filter((k) => s.approvals[k].status !== 'pending').slice(0, ids.length - 300).forEach((k) => { delete s.approvals[k]; });
    const same = Object.values(s.approvals).find((a) => a.status === 'pending' && a.hash === hash && a.by === who.name && a.task === (taskId || null));
    if (same) return { a: same, fresh: false };
    if (Object.values(s.approvals).filter((a) => a.status === 'pending').length >= 50) throw new AppError('queue_full', '50 actions already wait for the owner');
    const a = { id: newId('apr'), tool: t.name, args, hash, by: who.name, role: who.role, repos: who.repos, task: taskId || null, status: 'pending', created: iso(), expires: iso(now() + 3 * 864e5) };
    s.approvals[a.id] = a;
    return { a, fresh: true };
  });
  if (r.fresh) tell('🔐 Approval needed\n' + r.a.by + ' wants to run ' + t.name + '\n' + clip(args, 900), null, [{ text: '✅ Approve', callback_data: 'ok:' + r.a.id }, { text: '⛔ Deny', callback_data: 'no:' + r.a.id }]);
  return { approval_required: true, approval_id: r.a.id, message: 'The owner must approve this action. Check approval_list, or continue with other work.' };
}
function decide(id, approve, via) {
  const a = tx((s) => {
    const x = s.approvals[id];
    if (!x) throw new AppError('not_found', 'No approval ' + id);
    if (x.status !== 'pending' || new Date(x.expires).getTime() < now()) throw new AppError('conflict', 'This approval is no longer open');
    Object.assign(x, { status: approve ? 'approved' : 'denied', decided: iso(), via });
    const t = x.task && s.tasks[x.task];
    if (t) { if (t.status === 'waiting_approval') Object.assign(t, { status: 'queued', after: now(), updated: now() }); }
    else if (approve) x.run = addTask(s, { name: 'owner', role: 'owner', repos: ['*'] }, { kind: 'tool_call', title: x.tool + ' (approved)', input: { approval: id }, idempotency_key: 'approval:' + id, max_attempts: 1, priority: 10 }).task.id;
    return JSON.parse(JSON.stringify(x));
  });
  log('owner', approve ? 'approved' : 'denied', id, 'ok', a.tool + ' via ' + via);
  return a;
}
/** Marks the approval used before acting, so a crash can never run the action twice. */
function runApproved(id) {
  const a = tx((s) => { const x = s.approvals[id]; if (!x || x.status !== 'approved') throw new AppError('forbidden', 'This approval was already used or is not valid'); x.status = 'used'; return JSON.parse(JSON.stringify(x)); });
  if (sha256(a.tool + JSON.stringify(a.args)) !== a.hash) throw new AppError('forbidden', 'The approved arguments were changed');
  return call(a.tool, a.args, { id: a.by, name: a.by, role: a.role, repos: a.repos }, { approved: true });
}

/** The single entry point for every tool call, from every client and from the engine itself. */
function call(name, args, who, opt) {
  opt = opt || {};
  const t = Object.prototype.hasOwnProperty.call(TOOL_INDEX, name) ? TOOL_INDEX[name] : null;
  if (!t) throw new AppError('not_found', 'No tool "' + clip(name, 60) + '"');
  if (!allowed(who.role, t)) { log(who.name, name, '', 'denied', 'role ' + who.role); throw new AppError('forbidden', 'The role "' + who.role + '" may not use ' + name); }
  const problem = check(inputSchema(t), args || {});
  if (problem) throw new AppError('invalid_arguments', problem);
  args = args || {};
  if (t.write && props().getProperty('estop') && who.role !== 'owner') throw new AppError('stopped', 'Emergency stop is active. Only the owner can resume work.');
  if (args.repo && t.scope.startsWith('repo:')) requireRepo(args.repo, (t.needs ? [t.needs] : []).concat(t.needs && who.id === 'engine-agent' ? 'can_code' : []), who);
  const target = args.repo || args.id || args.key || args.name || args.title || '';
  if (t.approval && who.role !== 'owner' && !opt.approved) { const r = requestApproval(t, args, who, opt.task); log(who.name, name, target, 'approval_required', r.approval_id); return r; }
  try {
    const out = TOOL[name](args, { who, task: opt.task });
    if (t.write || t.owner) log(who.name, name, target, 'ok');
    return out;
  } catch (e) { log(who.name, name, target, 'error', e.message); throw e; }
}
