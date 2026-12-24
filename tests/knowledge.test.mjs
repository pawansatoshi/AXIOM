// The deterministic knowledge engine (shared/knowledge.js): exact answers, no false claims, never throws, fast.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { knowSolve, knowTopic } from '../shared/knowledge.js';

const cases = JSON.parse(readFileSync(new URL('../shared/knowledge-cases.json', import.meta.url), 'utf8'));

test('every shared case gives exactly the recorded answer, or nothing', () => {
  for (const c of cases.solve) {
    const r = knowSolve(c.q);
    assert.equal(r ? r.answer : null, c.answer, c.q);
    if (r) assert.equal(r.engine, c.engine, c.q);
  }
});

test('answers carry the full shape and say where they come from', () => {
  for (const c of cases.solve.filter(x => x.answer)) {
    const r = knowSolve(c.q);
    for (const k of ['engine', 'title', 'answer', 'source', 'license']) assert.equal(typeof r[k], 'string', c.q + ' ' + k);
    assert.ok(Array.isArray(r.steps) && Array.isArray(r.assumptions), c.q);
    assert.ok(r.unit === null || typeof r.unit === 'string', c.q);
  }
  assert.match(knowSolve('molar mass of H2O').source, /CIAAW 2021/);
  assert.match(knowSolve('planck constant').source, /CODATA 2022/);
});

test('topics for encyclopedia lookups', () => {
  for (const c of cases.topic) assert.equal(knowTopic(c.q), c.topic, c.q);
});

test('never throws and stays under 50 ms, whatever it is given', () => {
  const odd = [undefined, null, 42, {}, [], '', ' ', 'x'.repeat(301), '((((((((((', '2^999999', '9'.repeat(200), '1/0', '0^-1', 'sqrt(-1)', 'solve x^12 = 1',
    '[[1,2],[3]] * [[1]]', 'factorial of 100000', '10000000000000000000000000 mod 0', 'is 99999999999999999999999 prime', 'balance A + B -> C', 'molar mass of Xx2',
    'compound interest on 1 at 1% for 999999 years compounded daily', 'emi for 1 at 1% for 999 years', 'days between 0000-01-01 and 9999-12-31', '1e999 to km', 'probability of exactly 5 heads in 3 tosses',
    'mean of', 'derivative of', 'solve =', '= =', 'तीन जोड़ चार', '٣+٤', '2 + 2 = 5', 'x^2^2^2^2^2^2^2^2 = 1', 'eigenvalues of [[1,2,3,4,5],[1,2,3,4,5],[1,2,3,4,5],[1,2,3,4,5],[1,2,3,4,5]]'];
  for (let i = 0; i < 300; i++) odd.push(Array.from({ length: 1 + (i * 7919) % 60 }, (_, j) => '0123456789+-*/^()x=.,% sqrtlog!'[(i * 31 + j * 17) % 32]).join(''));
  for (const q of odd) {
    const t = performance.now();
    const r = knowSolve(q);
    assert.ok(performance.now() - t < 50, 'slow: ' + String(q).slice(0, 40));
    assert.ok(r === null || typeof r.answer === 'string');
    knowTopic(q);
  }
});

test('the module fits one shared scope: no imports, every top-level name starts with know', () => {
  const src = readFileSync(new URL('../shared/knowledge.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /^\s*import\s/m);
  assert.doesNotMatch(src, /\(\?<[=!]/, 'no regex lookbehind');
  const names = [...src.matchAll(/^(?:export )?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gm)].map(m => m[1]);
  assert.ok(names.length > 50);
  for (const n of names) assert.match(n, /^(?:know|KNOW)/, n);
});
