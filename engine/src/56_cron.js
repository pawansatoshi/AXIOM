// GitHub does not start scheduled workflows in this private repository on the free plan: on 23 December 2026 its API
// listed no run with the event "schedule". Google's timer starts them instead, at the times written in the workflow
// files of the default branch. Those files reach that branch only through a pull request the owner agreed to, so
// this can start nothing the owner has not already allowed to run on a schedule.
const HOME_REPO = 'pawansatoshi/AXIOM';
/** True when a five-field cron expression names this minute (UTC). Understands *, lists, ranges and steps. */
function cronMatches(cron, ms) {
  const d = new Date(ms);
  const at = [d.getUTCMinutes(), d.getUTCHours(), d.getUTCDate(), d.getUTCMonth() + 1, d.getUTCDay()], top = [59, 23, 31, 12, 6];
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  const hit = fields.map((f, i) => f.split(',').some((part) => {
    const m = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!m) return false;
    const from = m[1] === undefined ? (i === 2 || i === 3 ? 1 : 0) : Number(m[1]);
    const to = m[2] !== undefined ? Number(m[2]) : m[1] === undefined || m[3] ? top[i] : from;
    const v = i === 4 && at[4] === 0 && from === 7 ? 7 : at[i];
    return v >= from && v <= to && (v - from) % Number(m[3] || 1) === 0;
  }));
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
  const due = Object.keys(seen).filter((n) => again.includes(n) || cronDue(seen[n].crons, from, to) !== null);
  const own = due.length ? gh('GET', HOME_REPO, '/actions/runs?event=schedule&per_page=1').json.total_count : 0;
  if (own) return { skipped: 'GitHub runs its schedules itself', due };
  const branch = due.length && defaultBranch(HOME_REPO);
  const out = {};
  due.forEach((n) => { out[n] = attempt(() => { gh('POST', HOME_REPO, '/actions/workflows/' + n + '/dispatches', { json: { ref: branch } }); return 'started'; }); log('engine', 'workflow_started', HOME_REPO + '/' + n, out[n].error ? 'error' : 'ok', out[n].error); });
  const bad = Object.keys(out).filter((n) => out[n].error);
  props().setProperty('cron_again', JSON.stringify(bad.filter((n) => !again.includes(n))));
  if (bad.length) tell('⚠️ These scheduled workflows did not start: ' + bad.map((n) => n + ' (' + out[n].error + ')').join(', '), 'cron');
  return { started: out, scheduled: Object.keys(seen).filter((n) => seen[n].crons.length) };
};
