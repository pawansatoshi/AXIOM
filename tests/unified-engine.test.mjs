import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { build, engineSource } from '../scripts/build.mjs';
import { makeGoogle } from './gas.mjs';

const OWNER = { id: 'owner', name: 'owner', role: 'owner', repos: ['*'] };

function loadEngine() {
  build();
  const g = makeGoogle({ gateway: 'https://ws.example.workers.dev' });
  const instrumented = engineSource().replace(
    'return { setup: setup, handle: handle, tick: tick };',
    'return { setup: setup, handle: handle, tick: tick, ensureTrigger: ensureTrigger, migrateLegacyState: migrateLegacyState, localTaskAnswer: localTaskAnswer, classifyEngineeringScope: classifyEngineeringScope, askAI: askAI, call: call, tx: tx, readState: readState };',
  );
  vm.runInContext(instrumented, g.context, { filename: 'Engine-test.gs' });
  g.engine = vm.runInContext('Engine', g.context);
  return g;
}

test('Apps Script engine localTaskAnswer handles exact rationals, algebra, numerical calculus, and STEM without eval', () => {
  const g = loadEngine();
  const la = g.engine.localTaskAnswer;
  assert.equal(la('(12 + 8) * 3^2'), '180');
  assert.match(la('frac: 1/3 + 1/6'), /^1\/2\b/);
  assert.equal(la('solve: 2x + 4 = 10'), 'x = 3');
  assert.match(la('solve: 1x^2 - 5x + 6 = 0'), /x = 3, x = 2/);
  assert.match(la('deriv: x^2 + 3x at x=2'), /≈ 7\b/);
  assert.match(la('integral: x^2 from 0 to 3'), /≈ 9\b/);
  assert.match(la('molar mass: H2O'), /18\.015 g\/mol/);
  assert.equal(la('400 ka 25%'), '100');
  assert.equal(la('process.exit(1)'), null);
});

test('ensureTrigger locks, migrates to 1-minute interval create-before-delete, and deduplicates stray triggers', () => {
  const g = loadEngine();
  const legacyA = { id: 100, fn: 'onSchedule', every: 5, getHandlerFunction: () => 'onSchedule' };
  const legacyB = { id: 101, fn: 'onSchedule', every: 5, getHandlerFunction: () => 'onSchedule' };
  g.triggers.push(legacyA, legacyB);

  const locksBefore = g.locks;
  assert.equal(g.engine.ensureTrigger(), true);
  assert.ok(g.locks > locksBefore, 'ensureTrigger must acquire script lock');
  assert.equal(g.triggers.length, 1);
  assert.equal(g.triggers[0].every, 1);
  assert.equal(g.props.get('scheduler:interval'), '1');
  assert.ok(g.props.get('scheduler:reconciled_at'));

  // Stray duplicate after migration is deduplicated without recreating
  const kept = g.triggers[0];
  const stray = { id: 102, fn: 'onSchedule', every: 1, getHandlerFunction: () => 'onSchedule' };
  g.triggers.push(stray);
  assert.equal(g.engine.ensureTrigger(), true);
  assert.equal(g.triggers.length, 1);
  assert.equal(g.triggers[0], kept);
});

test('migrateLegacyState is idempotent and preserves IDs, checkpoints, approvals, and completed status', () => {
  const g = loadEngine();
  const s = {
    tasks: {
      task_old_done: { id: 'task_old_done', kind: 'ai_agent', title: 'Done work', status: 'done', result: 'ok', updated: 1000 },
      task_old_paused: { id: 'task_old_paused', kind: 'ai_agent', title: 'Paused work', status: 'paused', seq: 13, updated: 2000 },
    },
    schedules: {
      'old-sched': { kind: 'daily_report', title: 'Daily', next: 5000 },
    },
    approvals: { apr_1: { id: 'apr_1', status: 'pending' } },
  };
  g.engine.migrateLegacyState(s);
  assert.equal(s.schema_version, 2);
  assert.equal(s.tasks.task_old_done.status, 'done');
  assert.equal(s.tasks.task_old_done.result, 'ok');
  assert.equal(s.tasks.task_old_paused.seq, 13);
  assert.equal(s.tasks.task_old_paused.max, 4);
  assert.equal(s.schedules['old-sched'].every, 60);
  assert.equal(s.approvals.apr_1.status, 'pending');
  const firstMigratedAt = s.migrated_at;
  // Second run is a complete no-op
  g.engine.migrateLegacyState(s);
  assert.equal(s.migrated_at, firstMigratedAt);
});

test('askAI engineering-scope fallback is fail-closed on credentials and personal sensitive data', () => {
  const g = loadEngine().install();
  assert.equal(g.engine.classifyEngineeringScope([{ role: 'user', content: 'Refactor cron parser in engine/src/56_cron.js' }]), true);
  assert.equal(g.engine.classifyEngineeringScope([{ role: 'user', content: 'Key is sk-1234567890abcdefghijklmnop' }]), false);
  assert.equal(g.engine.classifyEngineeringScope([{ role: 'user', content: 'Here is my Aadhaar and bank account IFSC' }]), false);
  assert.equal(g.engine.classifyEngineeringScope([{ role: 'user', content: 'password=supersecret' }]), false);

  // Configure Gemini free tier while Cloudflare Workers AI is disabled
  g.route('GET', /generativelanguage\.googleapis\.com\/v1beta\/models/, () => ({ models: [{ name: 'models/gemini-2.0-flash' }] }));
  g.engine.call('connector_set', { name: 'gemini', value: { key: 'gem-test-key-0000' } }, OWNER);
  g.engine.call('provider_set', { id: 'gemini', enabled: true, no_billing_confirmed: true }, OWNER);
  g.engine.tx((s) => {
    s.providers.cloudflare = { enabled: false };
  });

  // Default confidential request MUST NOT route to Gemini
  assert.throws(
    () => g.engine.askAI([{ role: 'user', content: 'Refactor cron parser' }], { tier: 'small', privacy: 'confidential' }),
    /No free AI provider approved for confidential prompts/,
  );

  // Engineering-scope request with sensitive marker MUST still fail closed
  assert.throws(
    () => g.engine.askAI(
      [{ role: 'user', content: 'Check tax return ITR-1 details' }],
      { tier: 'small', privacy: 'confidential', engineering_scope: true, allow_engineering_fallback: true },
    ),
    /No free AI provider approved for confidential prompts/,
  );

  // Clean engineering-scope request fails over to Gemini successfully
  g.route('POST', /generativelanguage\.googleapis\.com/, () => ({
    candidates: [{ content: { parts: [{ text: 'Engineering review ok' }] } }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
  }));
  const ans = g.engine.askAI(
    [{ role: 'user', content: 'Refactor parseCronField in engine/src/56_cron.js' }],
    { tier: 'small', privacy: 'confidential', engineering_scope: true, allow_engineering_fallback: true },
  );
  assert.equal(ans.provider, 'gemini');
  assert.equal(ans.text, 'Engineering review ok');
});
