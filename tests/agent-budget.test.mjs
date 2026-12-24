// Token budgets: a role hands on what it has, a whole task stops with its checkpoint.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeGoogle, OWNER, AGENT, READER } from './gas.mjs';

const start = (kind, tokens, answers) => {
  const g = makeGoogle().install(); g.quiet(); g.engine.tick('trigger', 300000);
  g.engine.call('project_save', { id: 'app', name: 'App' }, OWNER);
  g.asked = 0;
  g.route('POST', /\/engine\/ai$/, () => { g.asked++; return { text: JSON.stringify(answers.length > 1 ? answers.shift() : answers[0]), model: 'm', tokens_in: tokens, tokens_out: 0 }; });
  const { id } = g.engine.call('task_create', { kind, title: 't', project: 'app', input: { prompt: 'x' }, max_attempts: 1 }, AGENT);
  const run = () => { g.engine.tick('trigger', 300000); return g.engine.call('task_get', { id }, READER); };
  return { g, id, run };
};
const look = { why: 'the value is 42', tool: 'memory_read', args: { project: 'app' } };
const PLAN = { done: true, steps: [{ role: 'deep-research', task: 'Find it' }], acceptance: ['found'] };

test('an agent stops at the budget of a task, and running it again gives a new one', () => {
  const { g, id, run } = start('ai_agent', 50000, [look]);
  const t = run();
  assert.equal(t.status, 'failed');
  assert.match(t.error, /Stopped after 150000 AI tokens/);
  assert.equal(g.asked, 3);
  g.engine.call('task_retry', { id }, OWNER);
  assert.match(run().error, /Stopped after 300000 AI tokens/);
  assert.equal(g.asked, 6);
});
test('a role of a team that reaches its budget hands on its notes, and the check decides', () => {
  const { run } = start('ai_team', 20000, [PLAN, look, look, look, { done: true, verdict: 'pass', summary: 'memory was read' }]);
  const t = run();
  assert.equal(t.status, 'done', t.error);
  assert.match(t.result, /Not finished within the role token budget. Last notes: the value is 42/);
});
test('a coordinator without a valid plan fails instead of starting the team', () => {
  const { run } = start('ai_team', 10, [{ done: true, steps: [] }]);
  const t = run();
  assert.equal(t.status, 'failed');
  assert.match(t.error, /Stopped after 14 steps/);
});
