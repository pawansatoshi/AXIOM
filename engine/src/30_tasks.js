// Queue with leases, retries, checkpoints and handover. Every change goes through tx(), so two
// executions can never claim the same task.
const ACTIVE = ['queued', 'running', 'paused', 'waiting_approval'];
const INTERNAL_KINDS = ['ai_agent', 'ai_team', 'ai_prompt', 'project_memory', 'repo_schedules', 'repo_backup', 'state_backup', 'cloud_monitor', 'daily_report', 'http_check', 'repo_sync', 'self_test', 'tool_call'];
const MAX_RUNNING = 3;

/** Work never has more rights than whoever asked for it: role and repositories travel with the task. */
function addTask(s, who, t) {
  if (t.idempotency_key) {
    const same = Object.values(s.tasks).find((x) => x.idem === t.idempotency_key);
    if (same) return { task: same, created: false };
  }
  if (Object.values(s.tasks).filter((x) => ACTIVE.includes(x.status)).length >= 200) throw new AppError('queue_full', 'The queue already holds 200 unfinished tasks');
  if (t.project && !s.projects[t.project]) throw new AppError('not_found', 'No project "' + t.project + '"');
  const task = {
    id: newId('task'), kind: t.kind, title: t.title, input: t.input || {}, project: t.project || null, status: 'queued', priority: t.priority || 0,
    by: who.name, role: who.role, repos: who.repos, idem: t.idempotency_key || null, attempts: 0, max: t.max_attempts || 4, after: now() + (t.delay_seconds || 0) * 1000,
    lease: null, seq: 0, result: null, error: null, created: now(), updated: now(),
  };
  s.tasks[task.id] = task;
  return { task, created: true };
}

const mustTask = (s, id) => { const t = s.tasks[id]; if (!t) throw new AppError('not_found', 'No task ' + id); return t; };
function mustLease(s, id, lease) {
  const t = mustTask(s, id);
  if (t.status !== 'running' || !t.lease || !sameText(t.lease.token, lease)) throw new AppError('lease_lost', 'This lease is no longer valid. Another agent may have taken over the task.');
  return t;
}
function start(s, t, owner, seconds) {
  t.status = 'running'; t.attempts++; t.updated = now();
  t.lease = { owner, token: newId('lease'), until: now() + seconds * 1000, seconds };
  return JSON.parse(JSON.stringify(t));
}
const ready = (t) => (t.status === 'queued' || t.status === 'paused') && t.after <= now();
const byPriority = (a, b) => b.priority - a.priority || a.created - b.created;

/** When the scheduler next has something to do. Until then a run ends without touching Drive. */
function nextDue(s) {
  const at = Object.values(s.schedules).filter((c) => c.enabled).map((c) => c.next);
  for (const t of Object.values(s.tasks)) {
    if (t.status === 'running') at.push(t.lease.until);
    else if ((t.status === 'queued' || t.status === 'paused') && INTERNAL_KINDS.includes(t.kind)) at.push(t.after);
  }
  return Math.min(...at, now() + 3600000);
}

/** Puts work whose worker died back in the queue, or fails it after the last attempt. */
function recoverLeases(s) {
  const out = [];
  for (const t of Object.values(s.tasks)) {
    if (t.status !== 'running' || t.lease.until > now()) continue;
    const dead = t.attempts >= t.max;
    Object.assign(t, { status: dead ? 'failed' : 'queued', error: 'The worker stopped before finishing', lease: null, updated: now(), after: now() });
    out.push(t.id + (dead ? ' failed' : ' requeued'));
  }
  return out;
}
const DEFAULT_SCHEDULES = [
  ['state-backup', 'state_backup', 'Back up workspace state', 1440],
  ['project-memory', 'project_memory', 'Save project memory as files', 180],
  ['repo-schedules', 'repo_schedules', 'Start scheduled GitHub workflows', 30],
  ['repo-sync', 'repo_sync', 'Import new repositories from GitHub', 60],
  ['repo-backup', 'repo_backup', 'Back up project repositories', 1440],
  ['cloud-monitor', 'cloud_monitor', 'Check Google Cloud billing and services', 720],
  ['daily-report', 'daily_report', 'Daily summary', 1440],
  ['self-test', 'self_test', 'Weekly system test', 10080],
];
/** Adds missing default schedules, also after an update brought a new one. The owner's changes stay. */
function ensureSchedules(s) {
  DEFAULT_SCHEDULES.forEach(([id, kind, title, every]) => {
    if (s.schedules[id]) return;
    // 02:30 UTC is 08:00 in India.
    const morning = Math.floor(now() / 864e5) * 864e5 + 2.5 * 36e5;
    s.schedules[id] = { kind, title, input: {}, project: null, every, enabled: true, last: null, next: id === 'daily-report' ? (morning > now() ? morning : morning + 864e5) : now() };
  });
}
/** Idempotent versioned migration for legacy tasks and recurring schedules. Never replays completed side effects. */
function migrateLegacyState(s) {
  if (!s.schema_version || s.schema_version < 2) {
    Object.values(s.tasks || {}).forEach((t) => {
      if (!t || typeof t !== 'object') return;
      if (typeof t.priority !== 'number') t.priority = 0;
      if (typeof t.attempts !== 'number') t.attempts = 0;
      if (typeof t.max !== 'number') t.max = 4;
      if (typeof t.seq !== 'number') t.seq = 0;
      if (typeof t.after !== 'number') t.after = t.updated || now();
      if (!t.migrated_v) t.migrated_v = 2;
    });
    Object.values(s.schedules || {}).forEach((c) => {
      if (!c || typeof c !== 'object') return;
      if (typeof c.enabled !== 'boolean') c.enabled = true;
      if (typeof c.every !== 'number' || c.every < 1) c.every = 60;
      if (!c.migrated_v) c.migrated_v = 2;
    });
    s.schema_version = 2;
    s.migrated_at = iso();
  }
}
function runSchedules(s) {
  migrateLegacyState(s);
  ensureSchedules(s);
  upgradeProjects(s);
  for (const id of Object.keys(s.schedules)) {
    const c = s.schedules[id];
    if (!c.enabled || c.next > now()) continue;
    const slot = c.next;
    // After downtime, run once and move to the next future slot instead of replaying every missed run.
    c.next = slot + Math.ceil((now() - slot + 1) / (c.every * 60000)) * c.every * 60000;
    // Coalesce recurring work while an earlier occurrence remains unfinished.
    if (Object.values(s.tasks).some(t => t.by === 'schedule:' + id && ACTIVE.includes(t.status))) continue;
    c.last = now();
    addTask(s, { name: 'schedule:' + id, role: c.role || 'agent', repos: c.repos || ['*'] }, { kind: c.kind, title: c.title, input: c.input, project: c.project, idempotency_key: 'schedule:' + id + ':' + slot });
  }
}
/** Moves tasks finished more than 14 days ago out of the live state, into archive/tasks-<month>.json. */
function archiveOld() {
  const old = Object.values(readState().tasks).filter((t) => !ACTIVE.includes(t.status) && t.updated < now() - 14 * 864e5);
  if (!old.length) return;
  const path = 'archive/tasks-' + today().slice(0, 7);
  withLock(() => { const a = Docs_.read(path, {}); old.forEach((t) => { a[t.id] = t; }); Docs_.write(path, a); });
  tx((s) => old.forEach((t) => { delete s.tasks[t.id]; }));
}

const readCheckpoints = (id) => Docs_.read('checkpoints/' + id, []);
/** The checkpoint reaches Drive before the task moves on, so a crash can only repeat a step, never lose one.
 * Attempts count failures in a row, so saved progress starts the count again. */
function saveCheckpoint(id, lease, actor, summary, state, extra) {
  return tx((s) => {
    const t = mustLease(s, id, lease);
    const all = readCheckpoints(id);
    const seq = (all.length ? all[all.length - 1].seq : 0) + 1;
    all.push({ seq, ts: iso(), actor, summary: redact(summary), state: state || {} });
    Docs_.write('checkpoints/' + id, all.length > 40 ? all.slice(0, 1).concat(all.slice(-39)) : all);
    Object.assign(t, extra);
    t.seq = seq; t.attempts = 1; t.updated = now(); t.lease.until = now() + t.lease.seconds * 1000;
    return { seq, lease_until: iso(t.lease.until) };
  });
}
const lastCheckpoint = (id) => { const c = readCheckpoints(id); return c.length ? c[c.length - 1] : null; };

function settle(id, lease, patch) {
  return tx((s) => {
    const t = mustLease(s, id, lease);
    Object.assign(t, patch, { lease: null, updated: now() });
    return JSON.parse(JSON.stringify(t));
  });
}

function runTask(task, deadline) {
  const actor = 'engine';
  const lease = task.lease.token;
  const ctx = {
    deadline, task,
    last: () => lastCheckpoint(task.id),
    save: (summary, state) => {
      if (props().getProperty('estop')) throw new AppError('stopped', 'Emergency stop');
      const saved = saveCheckpoint(task.id, lease, actor, summary, state, { tokens: task.tokens, team: task.team });
      task.attempts = 1;
      return saved;
    },
  };
  try {
    const result = KINDS[task.kind](task.input, ctx);
    const done = settle(task.id, lease, { status: 'done', result: clip(result === undefined ? 'ok' : result, 20000), error: null });
    log(actor, 'task_done', task.id, 'ok', task.title);
    if (['ai_agent', 'ai_team', 'ai_prompt'].includes(task.kind)) tell('✅ ' + task.title + '\n' + clip(done.result, 700));
  } catch (e) {
    if (e.code === 'lease_lost') return log(actor, 'task_lease_lost', task.id, 'skipped');
    if (e instanceof Yield) settle(task.id, lease, { status: 'queued', attempts: task.attempts - 1, after: Math.max(now(), e.after || deadline - 50000) }); // in the next run
    else if (e.waitFor) settle(task.id, lease, { status: 'waiting_approval', attempts: task.attempts - 1, error: null });
    else if (e.code === 'stopped') settle(task.id, lease, { status: 'queued', attempts: task.attempts - 1, after: now() });
    else if (e instanceof QuotaPause) {
      settle(task.id, lease, { status: 'paused', attempts: task.attempts - 1, after: e.resumeAt, error: e.message });
      log(actor, 'task_paused', task.id, 'quota', e.message);
      tell('⏸ ' + task.title + '\nFree quota is used up. It resumes at ' + iso(e.resumeAt) + '.', 'quota:' + task.id);
    } else {
      const final = task.attempts >= task.max || ['zero_cost_policy', 'not_connected', 'forbidden', 'invalid_arguments', 'not_found', 'not_verified', 'token_budget'].includes(e.code);
      const wait = Math.min(3600, 30 * Math.pow(2, task.attempts)) * 1000;
      settle(task.id, lease, { status: final ? 'failed' : 'queued', after: now() + wait, error: redact(clip(e.message || String(e), 800)) });
      log(actor, final ? 'task_failed' : 'task_retry', task.id, 'error', e.message);
      if (final) tell('❌ ' + task.title + '\n' + clip(e.message, 500));
    }
  }
}

/** One scheduler pass. Runs from the Apps Script time trigger, with nobody's device involved. */
function tick(source, budgetMs) {
  const began = now();
  const deadline = began + budgetMs;
  const rtKey = 'runtime:' + today();
  const used = Number(props().getProperty(rtKey) || 0);
  // Consumer accounts get 90 minutes of trigger runtime a day. Stop starting work at 75.
  const allowance = source === 'trigger' ? 75 * 60000 - used : Infinity;
  let ran = 0;
  // Written after every task, because Google ends a run after 6 minutes without warning.
  const beat = () => {
    props().setProperty('heartbeat', JSON.stringify({ at: now(), source, ran, ms: now() - began }));
    if (source !== 'trigger') return;
    props().setProperty(rtKey, String(used + now() - began));
    props().setProperty('trigger_at', String(now()));
  };
  try {
    if (props().getProperty('estop')) return { stopped: true, ran };
    const sha = props().getProperty('engine:sha');
    if (now() < Number(props().getProperty('due') || 0) && props().getProperty('due_sha') === String(sha)) return { idle: true, ran };
    props().setProperty('due_sha', String(sha)); // a new version always gets one full run
    const recovered = tx((s) => { const r = recoverLeases(s); runSchedules(s); return r; });
    recovered.forEach((r) => log('engine', 'lease_recovered', r));
    while (now() < deadline - Math.min(60000, budgetMs / 3) && now() - began < allowance && !props().getProperty('estop')) {
      const task = tx((s) => {
        if (Object.values(s.tasks).filter((t) => t.status === 'running' && t.lease.owner === 'engine').length >= MAX_RUNNING) return null;
        // Reconsider isolated public quota pauses when an eligible provider becomes available.
        // Never reclassify confidential tasks or bypass an active lease.
        const publicReady = Object.keys(PROVIDERS).some(id => providerState(s, id).available);
        const next = Object.values(s.tasks).filter((t) => INTERNAL_KINDS.includes(t.kind) && (ready(t) || (publicReady && t.status === 'paused' && !t.lease && t.attempts < t.max && !t.project && t.kind === 'ai_agent' && t.input && t.input.privacy === 'public' && t.input.isolated_public === true && !t.input.preflight && !(t.input.tools && t.input.tools.length) && !t.seq && /^No free AI provider is available/.test(t.error || '') && now() - t.updated >= 300000))).sort(byPriority)[0];
        return next ? start(s, next, 'engine', 420) : null;
      });
      if (!task) break;
      ran++;
      runTask(task, deadline);
      beat();
    }
    return { ran, recovered };
  } finally {
    if (source === 'trigger' && !used) props().getKeys().filter((k) => k.startsWith('runtime:') && k !== rtKey).forEach((k) => props().deleteProperty(k));
    beat();
    flushLog();
  }
}
