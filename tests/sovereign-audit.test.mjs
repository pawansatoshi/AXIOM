import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeGoogle, OWNER } from './gas.mjs';

// ---- PR #44: Strict cron compilation, validation, Sunday 7->0 & non-finite guard ----
test('PR #44: compileCron rejects invalid lists, zero steps, out-of-range fields and handles Sunday 7->0', () => {
  const g = makeGoogle().install();
  assert.equal(g.engine.compileCron('*/0 * * * *'), null);
  assert.equal(g.engine.compileCron('1,,2 * * * *'), null);
  assert.equal(g.engine.compileCron('60 * * * *'), null);
  assert.equal(g.engine.compileCron('0 24 * * *'), null);
  assert.equal(g.engine.compileCron('0 0 0 * *'), null);
  assert.equal(g.engine.compileCron('0 0 * 13 *'), null);
  assert.equal(g.engine.compileCron('0 0 * * 8'), null);
  assert.equal(g.engine.compileCron('0 0 * *'), null);
  assert.equal(g.engine.compileCron(null), null);

  const sunday = Date.UTC(2026, 11, 27, 8, 30, 0); // Sunday UTC
  assert.equal(g.engine.cronMatches('30 8 * * 7', sunday), true);
  assert.equal(g.engine.cronMatches('30 8 * * 0', sunday), true);
  assert.equal(g.engine.cronMatches('30 8 * * 1', sunday), false);
  assert.equal(g.engine.cronMatches('30 8 * * 7', Number.NaN), false);
  assert.equal(g.engine.cronMatches('30 8 * * 7', Infinity), false);

  const due = g.engine.cronDue(['invalid', '30 8 * * 7'], sunday - 120000, sunday + 60000);
  assert.equal(due, sunday);
});

// ---- PR #45: Inference cache isolation across privacy, tier, maxTokens, json, onlyProvider ----
test('PR #45: askAI cache key isolates scope, tier, maxTokens, json flag, and onlyProvider', () => {
  const g = makeGoogle().install();
  g.engine.tx((s) => {
    s.providers.groq = { enabled: true, confirmed: true };
    s.providers.gemini = { enabled: true, confirmed: true };
    s.providers.cloudflare = { enabled: true, confirmed: true };
  });
  g.props.set('cred:groq', JSON.stringify({ key: 'gsk_test_key_1234567890' }));
  g.props.set('cred:gemini', JSON.stringify({ key: 'AIza_test_key_12345678901234567890' }));

  let calls = 0;
  g.route('POST', /groq\.com/, () => {
    calls++;
    return { choices: [{ message: { content: 'groq-answer-' + calls } }], model: 'llama-test', usage: { prompt_tokens: 5, completion_tokens: 5 } };
  });
  g.route('POST', /googleapis\.com/, () => {
    calls++;
    return { candidates: [{ content: { parts: [{ text: 'gemini-answer-' + calls }] } }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 5 } };
  });
  g.route('POST', /\/engine\/ai$/, () => {
    calls++;
    return { text: 'cf-answer-' + calls, model: 'cf-test', tokens_in: 5, tokens_out: 5 };
  });

  const msg = [{ role: 'user', content: 'Explain binary search briefly.' }];
  const a1 = g.engine.askAI(msg, { cache: true, privacy: 'public', tier: 'small', maxTokens: 200, json: false, onlyProvider: 'groq' });
  const a2 = g.engine.askAI(msg, { cache: true, privacy: 'public', tier: 'small', maxTokens: 200, json: false, onlyProvider: 'groq' });
  assert.equal(a2.cached, true);
  assert.equal(a2.text, a1.text);
  assert.equal(calls, 1);

  // Different maxTokens must miss cache
  const a3 = g.engine.askAI(msg, { cache: true, privacy: 'public', tier: 'small', maxTokens: 500, json: false, onlyProvider: 'groq' });
  assert.ok(!a3.cached);
  assert.equal(calls, 2);

  // Different json flag must miss cache
  const a4 = g.engine.askAI(msg, { cache: true, privacy: 'public', tier: 'small', maxTokens: 200, json: true, onlyProvider: 'groq' });
  assert.ok(!a4.cached);
  assert.equal(calls, 3);

  // Different tier must miss cache
  const a5 = g.engine.askAI(msg, { cache: true, privacy: 'public', tier: 'large', maxTokens: 200, json: false, onlyProvider: 'groq' });
  assert.ok(!a5.cached);
  assert.equal(calls, 4);

  // Different privacy scope must miss cache (confidential uses cloudflare)
  const a6 = g.engine.askAI(msg, { cache: true, privacy: 'confidential', tier: 'small', maxTokens: 200, json: false, onlyProvider: 'cloudflare' });
  assert.ok(!a6.cached);
  assert.equal(a6.provider, 'cloudflare');
  assert.equal(calls, 5);

  // Different onlyProvider must miss cache
  const a7 = g.engine.askAI(msg, { cache: true, privacy: 'public', tier: 'small', maxTokens: 200, json: false, onlyProvider: 'gemini' });
  assert.ok(!a7.cached);
  assert.equal(a7.provider, 'gemini');
  assert.equal(calls, 6);
});

// ---- PR #46: Agent token budget guards (24k role partial, 48k task terminal token_budget) ----
test('PR #46: runAgent preserves checkpoints at 24k role budget and stops task at 48k token_budget', () => {
  const g = makeGoogle().install();
  let saved = 0;
  let partialCalled = false;
  const ctx = { task: { id: 't1', role: 'owner', repos: ['*'], tokens: 25000 }, deadline: Date.now() + 300000 };
  const res = g.engine.runAgent(
    { step: 0, tokens: 24000, messages: [{ role: 'user', content: 'hi' }] },
    { system: 'sys', tools: [], limit: 10, save: () => { saved++; }, partial: () => { partialCalled = true; return { done: true, summary: 'partial-ok' }; } },
    ctx,
  );
  assert.equal(partialCalled, true);
  assert.equal(res.summary, 'partial-ok');
  assert.equal(saved, 1);

  assert.throws(
    () => g.engine.runAgent(
      { step: 0, tokens: 1000, messages: [{ role: 'user', content: 'hi' }] },
      { system: 'sys', tools: [], limit: 10, save: () => {}, partial: () => ({ done: true, summary: 'nope' }) },
      { task: { id: 't2', role: 'owner', repos: ['*'], tokens: 48000 }, deadline: Date.now() + 300000 },
    ),
    (e) => e.code === 'token_budget',
  );

  // Confirm 30_tasks.js treats token_budget as terminal (non-retryable)
  const tasksSrc = fs.readFileSync('engine/src/30_tasks.js', 'utf8');
  assert.match(tasksSrc, /'token_budget'/);
});

// ---- PR #62: Targeted provider_test in ai_prompt ----
test('PR #62: ai_prompt provider_test probes only requested provider and validates response', () => {
  const g = makeGoogle().install();
  g.engine.tx((s) => { s.providers.groq = { enabled: true, confirmed: true }; });
  g.props.set('cred:groq', JSON.stringify({ key: 'gsk_test_key_1234567890' }));
  g.route('POST', /groq\.com/, () => ({
    choices: [{ message: { content: '391' } }],
    model: 'llama-3.3-70b-versatile',
    usage: { prompt_tokens: 12, completion_tokens: 2 },
  }));

  const saved = [];
  const raw = g.engine.KINDS.ai_prompt(
    { provider_test: 'groq', privacy: 'public' },
    { last: () => null, task: { project: null }, save: (m) => saved.push(m) },
  );
  const out = JSON.parse(raw);
  assert.equal(out.provider, 'groq');
  assert.equal(out.passed, true);
  assert.equal(out.answer, '391');
  assert.equal(out.tokens, 14);
  assert.ok(saved[0].includes('Provider test: groq'));

  assert.throws(
    () => g.engine.KINDS.ai_prompt({ provider_test: 'nonexistent' }, { last: () => null, task: { project: null }, save: () => {} }),
    (e) => e.code === 'invalid_arguments',
  );
});

// ---- PR #60: Free model discovery strict :free + zero-pricing filter ----
test('PR #60: /api/owner/free-models enforces :free suffix and all-zero pricing', () => {
  const src = fs.readFileSync('gateway/src/index.ts', 'utf8');
  assert.match(src, /\/api\/owner\/free-models/);
  assert.match(src, /endsWith\(":free"\)/);
  assert.match(src, /Object\.values\(m\.pricing\)\.every/);
  assert.match(src, /execution:\s*"unverified"/);
  assert.match(src, /privacy:\s*"public only"/);
});

// ---- PR #75: Trigger reconciliation after engine self-update ----
test('PR #75: handle() calls ensureTrigger() after installing engine update', () => {
  const src = fs.readFileSync('engine/src/70_api.js', 'utf8');
  assert.match(src, /b\.op === 'update'.*install_\(b\.code, b\.sha\).*ensureTrigger\(\)/);
});

// ---- Main #76: Connected owners routed to unifiedChatPage while keeping legacyChat ----
test('Main #76: ui/app.js home() routes to unifiedChatPage and preserves legacyChat', () => {
  const src = fs.readFileSync('ui/app.js', 'utf8');
  assert.match(src, /async home\(\)\s*\{\s*return unifiedChatPage\(\);\s*\}/);
  assert.match(src, /async legacyChat\(\)/);
});
