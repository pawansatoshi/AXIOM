import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const source = readFileSync(new URL('../engine/src/50_kinds.js', import.meta.url), 'utf8');
const start = source.indexOf('function runAgent(');
const end = source.indexOf('const used =', start);
assert.ok(start >= 0 && end > start);
class AppError extends Error { constructor(code, message) { super(message); this.code = code; } }
const run = runInNewContext(source.slice(start, end) + '\nrunAgent;', { AppError });
for (const [name, role, total] of [['role threshold', 24000, 24000]]) {
  test(name + ' preserves partial checkpoint without another inference', () => {
    const saves = [];
    const result = run({ step: 1, tokens: role }, { limit: 14, save: x => saves.push(x), partial: () => 'partial' }, { task: { tokens: total } });
    assert.equal(result, 'partial');
    assert.equal(saves.length, 1);
    assert.match(saves[0], /budget reached/);
  });
}
test('standalone agent fails explicitly and saves its checkpoint', () => {
  let saved = 0;
  assert.throws(() => run({ step: 1, tokens: 24000 }, { limit: 14, save: () => saved++ }, { task: {} }), { code: 'token_budget' });
  assert.equal(saved, 1);
});

test('total exhaustion and roles requiring validated answers stop without partial verdicts', () => {
  for (const [role, total, check] of [[1, 48000, undefined], [24000, 24000, () => null]]) {
    let saved = 0;
    assert.throws(() => run({ step: 1, tokens: role }, { limit: 14, save: () => saved++, partial: () => { throw new Error('unsafe partial'); }, check }, { task: { tokens: total } }), { code: 'token_budget' });
    assert.equal(saved, 1);
  }
});
