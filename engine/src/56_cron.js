// GitHub starts scheduled workflows of this private repository rarely: on 23 December 2026 it started one run, an hour
// late, and left out all others. Google's timer starts the missing ones, at the times written in the workflow
// files of the default branch. Those files reach that branch only through a pull request the owner agreed to, so
// this can start nothing the owner has not already allowed to run on a schedule.
const HOME_REPO = 'pawansatoshi/AXIOM';
function parseCronField(field, min, max, isWeekday) {
  if (!field) return null;
  const parts = field.split(',');
  const ranges = [];
  for (let p = 0; p < parts.length; p++) {
    const part = parts[p];
    if (!part) return null;
    const m = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    const step = m[3] === undefined ? 1 : Number(m[3]);
    if (!Number.isInteger(step) || step < 1) return null;
    const upper = isWeekday ? 7 : max;
    const from = m[1] === undefined ? min : Number(m[1]);
    const to = m[2] !== undefined ? Number(m[2]) : m[1] === undefined || m[3] !== undefined ? upper : from;
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < min || to > upper || from > to) return null;
    ranges.push([from, to, step]);
  }
  return ranges;
}
/** True when a five-field cron expression names this minute (UTC). Understands *, lists, ranges and steps. */
function cronMatches(cron, ms) {
  if (typeof cron !== 'string') return false;
  const d = new Date(ms);
  const at = [d.getUTCMinutes(), d.getUTCHours(), d.getUTCDate(), d.getUTCMonth() + 1, d.getUTCDay()];
  const bounds = [[0, 59, false], [0, 23, false], [1, 31, false], [1, 12, false], [0, 7, true]];
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  const hit = [];
  for (let i = 0; i < 5; i++) {
    const b = bounds[i];
    const ranges = parseCronField(fields[i], b[0], b[1], b[2]);
    if (!ranges) return false;
    hit.push(ranges.some((r) => {
      const v = b[2] && at[4] === 0 && r[0] <= 7 && r[1] === 7 ? 7 : at[i];
      return v >= r[0] && v <= r[1] && (v - r[0]) % r[2] === 0;
    }));
  }
  // Cron's own rule: with both a day of the month and a weekday, either is enough.
  const days = fields[2] !== '*' && fields[4] !== '*' ? hit[2] || hit[4] : hit[2] && hit[4];
  return hit[0] && hit[1] && hit[3] && days;
}
/** The newest of the workflow's times that lies after `from` and up to `to`. Looks back one day at most. */
function cronDue(crons, from, to) {
  for (let t = Math.floor(to / 60000) * 60000; t > Math.max(from, to - 864e5); t -= 60000) if (crons.some((c) => cronMatches(c, t))) return t;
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
