import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const source = readFileSync(new URL('../engine/src/40_services.js', import.meta.url), 'utf8');
const start = source.indexOf('function askAI(');
const end = source.indexOf('// ---- Google Slides', start);
assert.ok(start >= 0 && end > start);
const keys = [];
const context = { redact: x => x, sha256: x => x, CacheService: { getScriptCache: () => ({ get: k => { keys.push(k); return '{"text":"synthetic"}'; } }) } };
const ask = runInNewContext(source.slice(start,end) + '\naskAI;', context);
const messages = [{role:'user',content:'synthetic'}];
test('cache isolates confidentiality, format, token budget and tier', () => {
  for (const options of [{},{privacy:'public'},{json:true},{maxTokens:2000},{tier:'large'}]) ask(messages,{cache:true,...options});
  assert.equal(new Set(keys).size,5);
});
test('default privacy and explicit confidential share only confidential cache', () => {
  ask(messages,{cache:true});
  ask(messages,{cache:true,privacy:'confidential'});
  assert.equal(keys.at(-1),keys.at(-2));
});
