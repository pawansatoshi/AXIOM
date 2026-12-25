import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { makeGoogle, OWNER, AGENT, READER } from './gas.mjs';

const ready = () => { const g = makeGoogle().install(); g.quiet(); g.engine.tick('trigger', 300000); return g; };
const ai = (g, answers) => { g.asked = []; g.route('POST', /\/engine\/ai$/, (_u, r) => { g.asked.push(JSON.parse(r.payload)); const a = answers.shift(); if (typeof a === 'function') return a(); return Array.isArray(a) ? a : { text: JSON.stringify(a), model: 'm', tokens_in: 10, tokens_out: 5 }; }); };
const goal = (g, extra) => g.engine.call('task_create', { kind: 'ai_team', title: 'Fact', project: 'app', input: { prompt: 'Save the fact' }, ...extra }, AGENT).id;
const get = (g, id) => JSON.parse(JSON.stringify(g.engine.call('task_get', { id }, READER)));
const PLAN = { done: true, steps: [{ role: 'deep-research', task: 'Find and save the fact' }], acceptance: ['memory holds the fact'] };
const save = (value) => ({ why: 'save', tool: 'memory_save', args: { project: 'app', key: 'fact', value, version: null } });
const look = { why: 'look', tool: 'memory_read', args: { project: 'app', key: 'fact' } };
const team = () => { const g = ready(); g.engine.call('project_save', { id: 'app', name: 'App' }, OWNER); return g; };

test('the role list has 31 roles in one hierarchy', () => {
  const roles = JSON.parse(readFileSync(new URL('../shared/roles.json', import.meta.url), 'utf8'));
  const chiefs = Object.keys(roles).filter((k) => roles[k].chief === 'coordinator');
  assert.equal(Object.keys(roles).length, 31);
  assert.equal(chiefs.length, 6);
  for (const c of chiefs) assert.equal(Object.values(roles).filter((r) => r.chief === c).length, 4);
});

test('a team plans, uses only the roles it needs, and an independent role checks the work', () => {
  const g = team();
  ai(g, [PLAN, save('42'), { done: true, summary: 'Saved 42' }, { done: true, verdict: 'pass', summary: 'looks fine' }, look, { done: true, verdict: 'pass', summary: 'memory holds 42' }]);
  const id = goal(g);
  g.engine.tick('trigger', 300000);
  const t = get(g, id);
  assert.equal(t.status, 'done', t.error);
  assert.match(t.result, /Checked independently: memory holds 42/);
  assert.equal(g.engine.call('memory_read', { project: 'app', key: 'fact' }, READER).value, '42', 'null for an optional argument is ignored');
  const st = t.checkpoints.at(-1).state;
  assert.deepEqual(st.work.map((w) => w.role), ['coordinator', 'deep-research', 'verification']);
  assert.deepEqual(st.work[1].tools, { memory_save: 1 });
  assert.equal(st.work[2].tokens, 45);
  assert.deepEqual(t.team.map((x) => x.role + ':' + x.state), ['coordinator:done', 'deep-research:done', 'verification:done']);
  assert.match(g.asked[4].messages.at(-1).content, /have not looked at the work yet/, 'a verdict without evidence does not count');
  assert.ok(!g.asked[3].messages[0].content.includes('github_commit') && !g.asked[3].messages[0].content.includes('memory_save('), 'the verifier cannot change anything');
});

test('failed checks lead to corrections, a lesson, and an honest failure in the end', () => {
  const g = team();
  const bad = { done: true, verdict: 'fail', problems: 'The value is wrong' }, end = { done: true, summary: 'done' };
  ai(g, [PLAN, save('41'), end, look, bad, save('42'), end, look, { done: true, verdict: 'pass', summary: 'now 42' }]);
  const one = goal(g);
  g.engine.tick('trigger', 300000);
  assert.equal(get(g, one).status, 'done');
  assert.match(g.engine.call('memory_read', { project: 'app' }, READER).entries.find((e) => e.key.startsWith('lesson/')).value, /The value is wrong/);
  ai(g, [PLAN, end, look, bad, end, look, bad, end, look, bad]);
  const two = goal(g);
  g.engine.tick('trigger', 300000);
  assert.equal(get(g, two).status, 'failed');
  assert.match(get(g, two).error, /still found problems after 2 corrections/);
  assert.match(g.asked[0].messages[0].content, /Notes from earlier work[\s\S]*value is wrong/, 'the next plan knows the lesson');
});

test('a team continues after its quota ran out, without repeating finished parts', () => {
  const g = team();
  const reset = g.clock + 36e5;
  ai(g, [PLAN, save('42'), [429, { error: 'quota_exhausted', message: 'used up', resume_at: reset }], { done: true, summary: 'Saved' }, look, { done: true, verdict: 'pass', summary: '42' }]);
  const id = goal(g);
  g.engine.tick('trigger', 300000);
  assert.equal(get(g, id).status, 'paused');
  assert.deepEqual(get(g, id).team.map((x) => x.role + ':' + x.state), ['coordinator:done', 'deep-research:working', 'verification:next']);
  g.clock = reset + 1000;
  g.engine.tick('trigger', 300000);
  assert.equal(get(g, id).status, 'done', get(g, id).error);
  assert.equal(g.engine.call('memory_read', { project: 'app', key: 'fact' }, READER).version, 1);
});

test('several readings fit in one step, and a change among them is refused', () => {
  const g = team();
  g.engine.call('memory_save', { project: 'app', key: 'fact', value: '42' }, AGENT);
  const batch = { why: 'fact is needed', calls: [{ tool: 'memory_read', args: { project: 'app', key: 'fact' } }, { tool: 'drive_list', args: { folder: 'research' } }, { tool: 'memory_save', args: { project: 'app', key: 'fact', value: '0' } }, { tool: 'nothing' }, null] };
  ai(g, [PLAN, batch, { done: true, summary: 'fact is 42' }, { calls: [look] }, { done: true, verdict: 'pass', summary: 'memory holds 42' }]);
  const id = goal(g);
  g.engine.tick('trigger', 300000);
  const t = get(g, id);
  assert.equal(t.status, 'done', t.error);
  const seen = g.asked[2].messages.at(-1).content;
  assert.match(seen, /42/);
  assert.match(seen, /memory_save changes something/);
  assert.match(seen, /There is no tool/);
  assert.equal(g.engine.call('memory_read', { project: 'app', key: 'fact' }, READER).value, '42');
  assert.deepEqual(t.checkpoints.at(-1).state.work[1].tools, { memory_read: 1, drive_list: 1 });
  assert.match(g.asked[0].messages[0].content, /deep-research: .*Tools: .*memory_save/, 'the planner knows who can save');
});

test('a specialist that runs out of steps hands on what it has, and the check decides', () => {
  const g = team();
  const slow = Array.from({ length: 13 }, (_, i) => ({ ...look, why: 'note ' + i }));
  ai(g, [PLAN, save('42'), ...slow, look, { done: true, verdict: 'pass', summary: 'memory holds 42' }]);
  const id = goal(g);
  for (let i = 0; i < 4 && get(g, id).status !== 'done'; i++) g.engine.tick('trigger', 300000);
  const t = get(g, id);
  assert.equal(t.status, 'done', t.error);
  assert.match(t.result, /Not finished within 14 steps\. Last notes: .*note 12/);
  assert.match(g.asked[14].messages.at(-1).content, /This is your last step/);
  assert.match(g.asked[12].messages.at(-1).content, /3 steps left/);
});

test('project memory: readable files with checksums, no repeated history, damage is noticed', () => {
  const g = team();
  ai(g, [PLAN, save('42'), { done: true, summary: 'Saved' }, look, { done: true, verdict: 'pass', summary: '42 is there' }]);
  const id = goal(g);
  g.engine.tick('trigger', 300000);
  g.engine.call('task_create', { kind: 'external', title: 'Later', project: 'app' }, AGENT);
  g.engine.call('memory_save', { project: 'app', key: 'best/score', value: '171953' }, AGENT);
  const run = () => { const t = g.engine.call('task_create', { kind: 'project_memory', title: 'm' }, AGENT); g.engine.tick('trigger', 300000); return get(g, t.id); };
  const r = run();
  assert.equal(r.status, 'done', r.error);
  const read = (name) => g.file(name).data.toString();
  assert.match(read('PROJECT_CONTEXT.md'), /\*\*fact\*\* \(Workspace agent/);
  assert.equal(JSON.parse(read('TASK_QUEUE.json')).tasks[0].title, 'Later');
  assert.equal(JSON.parse(read('BEST_RESULTS.json')).results[0].value, '171953');
  assert.equal(JSON.parse(read('result-' + id + '.json')).team.length, 3);
  const manifest = JSON.parse(read('RECOVERY_MANIFEST.json'));
  assert.equal(manifest.files.length, 7);
  for (const f of manifest.files) assert.equal(crypto.createHash('sha256').update(g.files.get(f.id).data).digest('hex'), f.sha256);
  const writes = () => g.requests.filter((x) => x.method === 'PATCH' && x.url.includes(g.file('CURRENT_STATE.json').id)).length;
  const before = writes();
  assert.match(JSON.stringify(run().result), /unchanged/);
  assert.equal(writes(), before);
  g.engine.call('memory_save', { project: 'app', key: 'x', value: 'y' }, AGENT);
  run();
  assert.equal(read('EXPERIMENT_HISTORY.jsonl').trim().split('\n').length, 1);
  assert.equal([...g.files.values()].filter((f) => f.name === 'PROJECT_CONTEXT.md').length, 1);
  g.file('LESSONS_LEARNED.md').data = Buffer.from('damaged');
  const t = g.engine.call('task_create', { kind: 'self_test', title: 's' }, AGENT);
  g.engine.tick('trigger', 300000);
  assert.match(JSON.stringify(get(g, t.id).result), /LESSONS_LEARNED\.md does not match/);
});

test('cron expressions name the right minutes', () => {
  const { cronMatches: m, cronDue } = ready().engine;
  const at = (s) => Date.parse(s + ':00Z');
  assert.ok(m('23 */3 * * *', at('2026-12-23T18:23')) && !m('23 */3 * * *', at('2026-12-23T19:23')));
  assert.ok(m('8 1,5,9,13 * * *', at('2026-12-23T13:08')) && !m('8 1,5,9,13 * * *', at('2026-12-23T12:08')));
  assert.ok(m('0 0 * * 7', at('2026-12-27T00:00')) && m('0 0 * * 1-5', at('2026-12-28T00:00')) && !m('0 0 * * 1-5', at('2026-12-27T00:00')));
  assert.ok(m('0 0 1 * 1', at('2026-12-28T00:00')) && !m('0 0 1 * *', at('2026-12-28T00:00')) && !m('nonsense', at('2026-12-28T00:00')));
  assert.ok(m('0 0 * * 5-7', at('2026-12-27T00:00')), 'Sunday matches ranges ending in 7');
  for (const bad of ['1,,2 * * * *', '*/5/2 * * * *', '*/0 * * * *', '5-2 * * * *', '99 * * * *', '1,bad,2 * * * *', '0 0 * * 8']) {
    assert.equal(m(bad, at('2026-12-28T00:00')), false, `malformed cron should be rejected: ${bad}`);
  }
  assert.equal(cronDue(['23 */3 * * *'], at('2026-12-23T18:00'), at('2026-12-23T18:30')), at('2026-12-23T18:23'));
  assert.equal(cronDue(['23 */3 * * *'], at('2026-12-23T18:23'), at('2026-12-23T18:30')), null, 'never twice');
});

test('Google\'s timer starts the scheduled workflows of the default branch once, and nothing else', () => {
  const g = ready();
  g.clock = Date.parse('2099-12-23T18:00:00Z');
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const files = { 'a.yml': "on:\n  workflow_dispatch:\n  schedule:\n    - cron: '23 */3 * * *'\n", 'deploy.yml': 'on:\n  workflow_dispatch:\n', 'b.yml': "on:\n  schedule:\n    - cron: '23 * * * *'\n", 'c.yml': "on:\n  workflow_dispatch:\n#  - cron: '23 * * * *'\n" };
  const started = []; let native = null, broken = false;
  const R = 'repos\\/pawansatoshi\\/AXIOM', at = (m, re, fn) => g.route(m, new RegExp(R + re), fn);
  g.route('GET', /\/app$/, () => ({ slug: 'ws' }));
  at('GET', '$', () => ({ default_branch: 'main' }));
  at('GET', '\\/installation$', () => ({ id: 5 }));
  g.route('POST', /access_tokens$/, () => ({ token: 'ghs_x' }));
  at('GET', '\\/contents\\/', (u) => { const n = u.pathname.split('/').pop(); return files[n] ? { content: Buffer.from(files[n]).toString('base64') } : Object.keys(files).map((name) => ({ name, sha: 's' + name })); });
  at('GET', '\\/actions\\/workflows\\/a\\.yml\\/runs', () => ({ workflow_runs: native ? [{ created_at: native }] : [] }));
  at('POST', '.*\\/dispatches$', (u, r) => { if (broken) return [502, {}]; started.push([u.pathname.split('/').at(-2), JSON.parse(r.payload).ref]); return [204, {}]; });
  const run = () => { const t = g.engine.call('task_create', { kind: 'self_test', title: 'x' }, OWNER); g.engine.tx((s) => { s.tasks[t.id].kind = 'repo_schedules'; }); g.engine.tick('trigger', 300000); return get(g, t.id); };
  assert.match(JSON.stringify(run().result), /not connected/);
  g.engine.call('connector_set', { name: 'github_app', value: { id: '1', slug: 'ws', pem: privateKey.export({ type: 'pkcs1', format: 'pem' }) } }, OWNER);
  g.engine.call('project_save', { id: 'axiom', repo: 'pawansatoshi/AXIOM', can_code: true, can_branch: true }, OWNER);
  assert.equal(run().status, 'done');
  assert.deepEqual(started, [], 'the first look starts nothing');
  g.pass(30 * 60000); broken = true; run(); assert.equal(started.length, 0); broken = false; g.pass(5 * 60000); run();
  assert.deepEqual(started, [['a.yml', 'main']]);
  g.pass(30 * 60000); run();
  assert.equal(started.length, 1);
  native = '2099-12-23T21:40:00Z'; g.pass(3 * 36e5); run();
  assert.equal(started.length, 1, 'GitHub started this one itself, late');
  g.pass(3 * 36e5); run();
  assert.equal(started.length, 2, 'an earlier run of GitHub does not stop the next time');
  g.engine.call('project_save', { id: 'axiom', can_code: false }, OWNER);
  assert.match(run().error, /does not allow coding/);
});
