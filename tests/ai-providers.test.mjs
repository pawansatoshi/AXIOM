import test from 'node:test';
import assert from 'node:assert/strict';
import { makeGoogle, OWNER, AGENT } from './gas.mjs';

const code = (c) => (e) => { assert.equal(e.code, c, e.message); return true; };
const ready = () => { const g = makeGoogle().install(); g.quiet(); g.engine.tick('trigger', 300000); return g; };
const call = (g, name, args, who = OWNER) => g.engine.call(name, args, who);
const cloudflareEmpty = (g) => g.engine.tx((s) => { s.providers.cloudflare = { blocked: g.clock + 36e5 }; });
/** A provider in the OpenAI format. Records what it was sent. */
function serve(g, host, sent, answer = 'fine') {
  g.route('GET', new RegExp(host + '.*/models$'), () => ({ data: [{ id: 'my-model' }] }));
  g.route('POST', new RegExp(host + '.*/chat/completions$'), (_u, r) => { sent.push(JSON.parse(r.payload)); return { model: 'm', choices: [{ message: { content: answer } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }; });
}

test('Groq gets private work only after the owner allows it, and loses it with a new key', () => {
  const g = ready(), sent = [];
  serve(g, 'api\\.groq\\.com', sent);
  call(g, 'connector_set', { name: 'groq', value: { key: 'k' } });
  call(g, 'provider_set', { id: 'groq', enabled: true, no_billing_confirmed: true });
  cloudflareEmpty(g);
  assert.throws(() => call(g, 'ai_ask', { prompt: 'private 1' }, AGENT), code('quota_exhausted'));
  assert.equal(sent.length, 0);
  assert.throws(() => call(g, 'provider_set', { id: 'groq', private_work: true }, AGENT), code('forbidden'));
  assert.equal(call(g, 'provider_set', { id: 'groq', private_work: true }).confidential, true);
  assert.equal(call(g, 'ai_ask', { prompt: 'private 1' }, AGENT).provider, 'groq');
  call(g, 'connector_set', { name: 'groq', value: { key: 'k2' } });
  assert.throws(() => call(g, 'ai_ask', { prompt: 'private 2' }, AGENT), code('quota_exhausted'));
  assert.equal(sent.length, 1);
});

test('work that waits for free AI continues at once when another provider is allowed', () => {
  const g = ready(), sent = [];
  serve(g, 'api\\.groq\\.com', sent, '{"done":true,"summary":"finished"}');
  cloudflareEmpty(g);
  const t = call(g, 'task_create', { kind: 'ai_agent', title: 'g', input: { prompt: 'x' } }, AGENT);
  g.engine.tick('trigger', 300000);
  assert.equal(call(g, 'task_get', { id: t.id }).status, 'paused');
  call(g, 'connector_set', { name: 'groq', value: { key: 'k' } });
  call(g, 'provider_set', { id: 'groq', enabled: true, no_billing_confirmed: true, private_work: true });
  g.pass(6 * 60000); // far less than the hour Cloudflare needs
  g.engine.tick('trigger', 300000);
  assert.equal(call(g, 'task_get', { id: t.id }).status, 'done');
  assert.deepEqual(sent[0].response_format, { type: 'json_object' });
  assert.ok(sent[0].max_tokens <= 4000);
});

test('a prompt beyond the limit per minute is not sent to Groq', () => {
  const g = ready(), sent = [];
  serve(g, 'api\\.groq\\.com', sent);
  call(g, 'connector_set', { name: 'groq', value: { key: 'k' } });
  call(g, 'provider_set', { id: 'groq', enabled: true, no_billing_confirmed: true, private_work: true });
  cloudflareEmpty(g);
  assert.throws(() => call(g, 'ai_ask', { prompt: 'x'.repeat(30000) }, AGENT), code('quota_exhausted'));
  assert.equal(sent.length, 0);
});

test('own endpoints are optional, checked, free of paid hosts, and public only unless they are the owner\'s', () => {
  const g = ready(), sent = [];
  const set = (name, url, model = 'my-model') => call(g, 'connector_set', { name, value: { url, key: 'secret-key', model } });
  for (const url of ['http://ai.example.com/v1', 'https://127.0.0.1/v1', 'https://localhost/v1', 'https://box.local/v1', 'https://u:p@ai.example.com/v1', 'https://ai.example.com/v1?x=1']) assert.throws(() => set('custom', url), code('invalid_arguments'), url);
  for (const url of ['https://api.openai.com/v1', 'https://api.anthropic.com/v1']) assert.throws(() => set('custom', url), code('zero_cost_policy'), url);
  serve(g, 'ai\\.example\\.com', sent);
  assert.throws(() => set('custom', 'https://ai.example.com/v1', 'gone'), code('invalid_arguments'));
  for (const id of ['omniroute', 'custom']) {
    set(id, 'https://ai.example.com/v1/');
    assert.throws(() => call(g, 'provider_set', { id, enabled: true }), code('zero_cost_policy'));
    call(g, 'provider_set', { id, enabled: true, no_billing_confirmed: true });
  }
  cloudflareEmpty(g);
  assert.throws(() => call(g, 'ai_ask', { prompt: 'private' }, AGENT), code('quota_exhausted'));
  assert.equal(call(g, 'ai_ask', { prompt: 'known', privacy: 'public' }, AGENT).provider, 'omniroute');
  assert.throws(() => call(g, 'provider_set', { id: 'omniroute', private_work: true }), code('forbidden'));
  call(g, 'provider_set', { id: 'custom', private_work: true });
  assert.equal(call(g, 'ai_ask', { prompt: 'private' }, AGENT).provider, 'custom');
  assert.equal(sent[1].model, 'my-model');
  assert.ok(!JSON.stringify(call(g, 'provider_list', {})).includes('secret-key'));
});

test('an endpoint that fails is skipped, and the next free provider answers', () => {
  const g = ready(), sent = [];
  g.route('GET', /ai\.example\.com.*\/models$/, () => ({ data: [] }));
  g.route('POST', /ai\.example\.com/, () => [500, { error: { message: 'down' } }]);
  call(g, 'connector_set', { name: 'freellmapi', value: { url: 'https://ai.example.com/v1', key: 'k', model: 'auto' } });
  call(g, 'provider_set', { id: 'freellmapi', enabled: true, no_billing_confirmed: true });
  serve(g, 'own\\.example\\.org', sent);
  call(g, 'connector_set', { name: 'custom', value: { url: 'https://own.example.org/v1', key: 'k', model: 'my-model' } });
  call(g, 'provider_set', { id: 'custom', enabled: true, no_billing_confirmed: true });
  cloudflareEmpty(g);
  assert.equal(call(g, 'ai_ask', { prompt: 'known', privacy: 'public' }, AGENT).provider, 'custom');
  assert.match(call(g, 'provider_list', {}).providers.find((p) => p.id === 'freellmapi').last_error, /down/);
});
