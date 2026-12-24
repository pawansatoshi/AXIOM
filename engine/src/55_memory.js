// The memory of each project as plain files in Drive, so that any AI, a person or a new engine can continue the work
// without this program. Layout: projects/<name>/ with the files below and one folder per kind of content.
const PROJECT_FOLDERS = ['Context', 'Missions', 'Research', 'Skills', 'Agents', 'Tasks', 'Experiments', 'Checkpoints', 'Verified-Results', 'Reports', 'Backups', 'Campaigns'];
const HISTORY_LIMIT = 2e6;
const MEMORY_INDEX = 'projects/index';

/** Writes one file and proves it with Google's own checksum. */
function putFile(dir, files, name, text) {
  const digest = sha256(text);
  if (files[name] && files[name].sha256 === digest) return;
  const type = /\.jsonl?$/.test(name) ? JSON_TYPE : 'text/markdown';
  const id = files[name] ? files[name].id : Drive_.find(name, dir) || google('POST', DRIVE + '?fields=id', { json: { name, parents: [dir], mimeType: type } }).json.id;
  Drive_.write(id, text, type);
  if (Drive_.meta(id).sha256Checksum !== digest) throw new AppError('backup_damaged', name + ' was not stored correctly in Drive');
  files[name] = { id, sha256: digest, at: iso() };
}
const json = (v) => JSON.stringify(v, null, 2) + '\n';

function writeProjectMemory(s, p, mem, ix) {
  const tasks = Object.values(s.tasks).filter((t) => t.project === p.id).sort((a, b) => a.created - b.created);
  const open = tasks.filter((t) => ACTIVE.includes(t.status)), ended = tasks.filter((t) => !ACTIVE.includes(t.status));
  ix.dir = ix.dir || Drive_.mkdir(p.name.replace(/[\/\\]/g, '-'), Drive_.folder('projects'));
  ix.folders = ix.folders || {};
  ix.files = ix.files || {};
  PROJECT_FOLDERS.forEach((f) => { ix.folders[f] = ix.folders[f] || Drive_.mkdir(f, ix.dir); });
  const put = (name, text) => putFile(ix.dir, ix.files, name, text);
  const keys = (prefix) => Object.keys(mem).filter((k) => k.startsWith(prefix)).sort();
  const brief = (t) => ({ id: t.id, title: t.title, kind: t.kind, status: t.status, created: iso(t.created), updated: iso(t.updated), checkpoint: t.seq, error: t.error });

  put('PROJECT_CONTEXT.md', ['# ' + p.name, p.description || '', p.repo ? 'Repository: https://github.com/' + p.repo : 'No repository', 'Allowed: ' + (['read'].concat(RIGHTS.filter((k) => p[k]).map((k) => PERMISSION_NAMES[k])).join(', ')),
    '## Rules of the owner', p.instructions || 'None.', '## Facts and decisions', Object.keys(mem).filter((k) => !/^(lesson|best)\//.test(k)).sort().map((k) => '- **' + k + '** (' + mem[k].author + ', ' + mem[k].updated.slice(0, 10) + '): ' + clip(mem[k].value, 2000)).join('\n') || 'None yet.',
    '## How to continue', 'Read CURRENT_STATE.json and TASK_QUEUE.json. RECOVERY_MANIFEST.json lists every file with its SHA-256 and the backups.'].filter(Boolean).join('\n\n') + '\n');
  // The history grows by lines. A task already in it is never written twice, also after a crash between two files.
  const old = ix.files['EXPERIMENT_HISTORY.jsonl'] ? Drive_.read(ix.files['EXPERIMENT_HISTORY.jsonl'].id) : '';
  const fresh = ended.filter((t) => t.updated > (ix.upto || 0) && !old.includes('"' + t.id + '"'));
  ix.usage = ix.usage || {};
  const lines = fresh.map((t) => {
    const day = iso(t.updated).slice(0, 10), u = ix.usage[day] = ix.usage[day] || { done: 0, failed: 0, cancelled: 0, ai_tokens: 0 };
    u[t.status] = (u[t.status] || 0) + 1; u.ai_tokens += t.tokens || 0;
    const c = t.kind === 'ai_team' ? lastCheckpoint(t.id) : null, team = c && c.state && c.state.team ? c.state : null;
    if (team && t.status === 'done' && team.verified) putFile(ix.folders['Verified-Results'], ix.verified = ix.verified || {}, 'result-' + t.id + '.json', json({ task: brief(t), goal: t.input.prompt, acceptance: team.acceptance, verified: team.verified, corrections: team.corrections, team: team.work, result: t.result }));
    return JSON.stringify(Object.assign(brief(t), { by: t.by, ai_tokens: t.tokens || 0, result: clip(t.result, 1500), team: team ? team.work.map((w) => w.role) : undefined }));
  });
  if (lines.length) {
    let text = old;
    if (old.length > HISTORY_LIMIT) { putFile(ix.folders.Experiments, ix.older = ix.older || {}, 'EXPERIMENT_HISTORY until ' + iso().replace(/[:.]/g, '-') + '.jsonl', old); text = ''; }
    put('EXPERIMENT_HISTORY.jsonl', text + lines.join('\n') + '\n');
  } else if (!old) put('EXPERIMENT_HISTORY.jsonl', '');
  put('CURRENT_STATE.json', json({ project: p.id, unfinished: open.map(brief), last_finished: ended.slice(-10).map((t) => Object.assign(brief(t), { result: clip(t.result, 1500) })), schedules: Object.keys(s.schedules).filter((k) => s.schedules[k].project === p.id && s.schedules[k].enabled) }));
  put('TASK_QUEUE.json', json({ tasks: open.map((t) => Object.assign(brief(t), { input: t.input, priority: t.priority, next_run: iso(t.after) })) }));
  put('BEST_RESULTS.json', json({ results: keys('best/').map((k) => Object.assign({ name: k.slice(5) }, mem[k])), verified_tasks: Object.keys(ix.verified || {}).map((n) => n.slice(7, -5)) }));
  put('LESSONS_LEARNED.md', '# Lessons\n\n' + (keys('lesson/').map((k) => '- ' + mem[k].updated.slice(0, 10) + ': ' + mem[k].value.replace(/\s*\n\s*/g, ' ')).join('\n') || 'None yet.') + '\n');
  put('RESOURCE_USAGE.json', json({ money: 0, days: ix.usage }));
  const checkpoints = open.filter((t) => t.seq).map((t) => { const id = Docs_.id('checkpoints/' + t.id); return { task: t.id, file: id, sha256: Drive_.meta(id).sha256Checksum }; });
  const backup = (kind, source) => { const b = s.backups.filter((x) => x.kind === kind && x.source === source).pop(); return b ? { id: b.id, file: b.file, sha256: b.sha256, created: b.created, commit: b.commit } : null; };
  put('RECOVERY_MANIFEST.json', json({ project: p.id, files: Object.keys(ix.files).filter((n) => n !== 'RECOVERY_MANIFEST.json').map((name) => Object.assign({ name }, ix.files[name])), checkpoints, workspace_backup: backup('state', 'workspace'), repository_backup: p.repo ? backup('repo', p.repo) : null,
    restore: 'Install the engine again and restore the workspace backup, which holds the tasks and the memory of every project. The repository backup is a zip of the named commit.' }));
  ix.upto = Math.max.apply(null, [ix.upto || 0].concat(ended.map((t) => t.updated)));
}

/** Only projects with work or memory get files, and only when something changed. */
KINDS.project_memory = function (input, ctx) {
  const last = ctx.last();
  const done = (last && last.state && last.state.done) || {};
  const s = readState();
  const known = Drive_.list('memory', 200).map((f) => f.name.replace(/\.json$/, ''));
  for (const p of Object.values(s.projects)) {
    if (done[p.id] || p.hidden || (input.project && p.id !== input.project)) continue;
    const mine = Object.values(s.tasks).filter((t) => t.project === p.id && !t.private); // any connected agent can read these files
    if (!mine.length && !known.includes(p.id)) continue;
    if (now() > ctx.deadline - 120000) throw new Yield();
    const mem = Docs_.read(memKey(p.id), {});
    const all = Docs_.read(MEMORY_INDEX, {});
    const ix = all[p.id] || {};
    const mark = sha256(JSON.stringify([p, mem, mine.map((t) => [t.id, t.status, t.seq, t.updated]), s.backups.filter((b) => b.source === p.repo).map((b) => b.id)]));
    if (ix.mark === mark) { done[p.id] = 'unchanged'; continue; }
    done[p.id] = attempt(() => { writeProjectMemory(s, p, mem, ix); ix.mark = mark; return 'saved'; });
    withLock(() => { const now_ = Docs_.read(MEMORY_INDEX, {}); now_[p.id] = ix; Docs_.write(MEMORY_INDEX, now_); });
    ctx.save('Memory of ' + p.name + ': ' + (done[p.id].error || done[p.id]), { done });
  }
  const bad = Object.keys(done).filter((k) => done[k].error);
  if (bad.length) throw new AppError('memory_failed', bad.map((k) => k + ': ' + done[k].error).join('; '));
  return done;
};
/** Reads every file of every project memory back and compares it with the manifest. */
function testProjectMemory() {
  const all = Docs_.read(MEMORY_INDEX, {});
  let files = 0;
  Object.keys(all).forEach((id) => Object.keys(all[id].files || {}).forEach((name) => { same(sha256(Drive_.read(all[id].files[name].id)), all[id].files[name].sha256, id + '/' + name); files++; }));
  return { projects: Object.keys(all).length, files };
}
