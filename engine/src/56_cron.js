// GitHub starts scheduled workflows of this private repository rarely: on 23 December 2026 it started one run, an hour
// late, and left out all others. Google's timer starts the missing ones, at the times written in the workflow
// files of the default branch. Those files reach that branch only through a pull request the owner agreed to, so
// this can start nothing the owner has not already allowed to run on a schedule.
const HOME_REPO = 'pawansatoshi/AXIOM';
/** True when a five-field cron expression names this minute (UTC). Understands *, lists, ranges and steps. */
function compileCron(cron) {
  if (typeof cron !== 'string') return null;
  const low = [0, 0, 1, 1, 0], high = [59, 23, 31, 12, 7];
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const sets = [];
  for (let i = 0; i < 5; i++) {
    const set = new Set();
    for (const part of fields[i].split(',')) {
      const m = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
      if (!m) return null;
      const from = m[1] === undefined ? low[i] : Number(m[1]);
      const to = m[2] !== undefined ? Number(m[2]) : m[1] === undefined || m[3] ? high[i] : from;
      const step = Number(m[3] || 1);
      if (![from, to, step].every(Number.isSafeInteger) || from < low[i] || to > high[i] || from > to || step < 1) return null;
      for (let v = from; v <= to; v += step) set.add(i === 4 && v === 7 ? 0 : v);
    }
    sets.push(set);
  }
  return { sets, eitherDay: fields[2] !== '*' && fields[4] !== '*' };
}
function compiledCronMatches(c, ms) {
  if (!c || !Number.isFinite(ms)) return false;
  const d = new Date(ms);
  if (!Number.isFinite(d.getTime())) return false;
  const at = [d.getUTCMinutes(), d.getUTCHours(), d.getUTCDate(), d.getUTCMonth() + 1, d.getUTCDay()];
  const hit = c.sets.map((s, i) => s.has(at[i]));
  return hit[0] && hit[1] && hit[3] && (c.eitherDay ? hit[2] || hit[4] : hit[2] && hit[4]);
}
function cronMatches(cron, ms) {
  return compiledCronMatches(compileCron(cron), ms);
}
/** The newest of the workflow's times that lies after `from` and up to `to`. Looks back one day at most. */
function cronDue(crons, from, to) {
  const compiled = crons.map(compileCron).filter(Boolean);
  if (!compiled.length) return null;
  for (let t = Math.floor(to / 60000) * 60000; t > Math.max(from, to - 864e5); t -= 60000) if (compiled.some((c) => compiledCronMatches(c, t))) return t;
  return null;
}
KINDS.repo_schedules = function () {
  if (!Object.values(readState().projects).some((p) => p.repo === HOME_REPO)) return { skipped: HOME_REPO + ' is not connected' };
  requireRepo(HOME_REPO, ['can_code'], { role: 'agent', repos: ['*'] });
  const known = JSON.parse(props().getProperty('cron_files') || '{}');
  const seen = {};
  gh('GET', HOME_REPO, '/contents/.github/workflows').json.filter((f) => /\.ya?ml$/.test(f.name)).forEach((f) => {
    if (known[f.name] && known[f.name].sha === f.sha) { seen[f.name] = known[f.name]; return; }
    const text = Utilities.newBlob(Utilities.base64Decode(gh('GET', HOME_REPO, '/contents/.github/workflows/' + ghPath(f.name)).json.content.replace(/\s/g, ''))).getDataAsString('UTF-8').replace(/^\s*#.*$/gm, '');
    const crons = []; const re = /cron:\s*['"]([^'"]+)['"]/g;
    for (let m; (m = re.exec(text));) crons.push(m[1]);
    seen[f.name] = { sha: f.sha, crons: /^\s*workflow_dispatch:/m.test(text) ? crons : [] };
  });
  props().setProperty('cron_files', JSON.stringify(seen));
  const to = now(), from = Number(props().getProperty('cron_checked') || to);
  // Written first: after a crash a time is missed, never started twice.
  props().setProperty('cron_checked', String(to));
  const again = JSON.parse(props().getProperty('cron_again') || '[]'); // GitHub did not answer last time
  const times = Object.fromEntries(Object.keys(seen).map((n) => [n, cronDue(seen[n].crons, from, to)]));
  const due = Object.keys(seen).filter((n) => again.includes(n) || times[n] !== null);
  const branch = due.length && defaultBranch(HOME_REPO);
  const out = {};
  due.forEach((n) => { out[n] = attempt(() => {
    // One run on this branch since the due time is enough, whoever started it.
    const newest = gh('GET', HOME_REPO, '/actions/workflows/' + n + '/runs?per_page=1&branch=' + encodeURIComponent(branch)).json.workflow_runs[0];
    if (times[n] !== null && newest && Date.parse(newest.created_at) >= times[n]) return 'already started';
    gh('POST', HOME_REPO, '/actions/workflows/' + n + '/dispatches', { json: { ref: branch } }); return 'started';
  }); log('engine', 'workflow_started', HOME_REPO + '/' + n, out[n].error ? 'error' : 'ok', out[n].error); });
  const bad = Object.keys(out).filter((n) => out[n].error);
  props().setProperty('cron_again', JSON.stringify(bad.filter((n) => !again.includes(n))));
  if (bad.length) tell('⚠️ These scheduled workflows did not start: ' + bad.map((n) => n + ' (' + out[n].error + ')').join(', '), 'cron');
  return { started: out, scheduled: Object.keys(seen).filter((n) => seen[n].crons.length) };
};
