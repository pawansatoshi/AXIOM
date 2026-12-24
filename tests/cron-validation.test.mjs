import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const context = vm.createContext({ KINDS: {} });
vm.runInContext(readFileSync(new URL('../engine/src/56_cron.js', import.meta.url), 'utf8'), context);
const sunday = Date.UTC(2026, 11, 27, 0, 0);
for (const [expression, expected] of [
  ['* * * * *', true], ['0 0 * * 7', true], ['0 0 * * 5-7', true],
  ['0 0 * * 1', false], ['0,,1 * * * *', false], ['*/5/2 * * * *', false],
  ['0,60 * * * *', false], ['*/0 * * * *', false], ['0 0 0 * 0', false],
  ['0 0 * 13 *', false], ['0 0 * * 8', false], ['0 0 28 * 0', true],
  ['0 0 * * 7-5', false],
]) {
  test('cron: ' + expression, () => assert.equal(context.cronMatches(expression, sunday), expected));
}

test('compiled scan preserves latest due minute and exclusive lower bound', () => {
  const to = Date.UTC(2026, 11, 27, 0, 17, 45);
  assert.equal(context.cronDue(['*/5 * * * *'], to - 3600000, to), Date.UTC(2026, 11, 27, 0, 15));
  assert.equal(context.cronDue(['*/5 * * * *'], Date.UTC(2026, 11, 27, 0, 15), to), null);
});
test('invalid schedules cannot dispatch and empty schedules return null', () => {
  assert.equal(context.cronDue(['0,60 * * * *', '*/0 * * * *'], sunday - 86400000, sunday), null);
  assert.equal(context.cronDue([], sunday - 86400000, sunday), null);
});
test('scan parses each expression once instead of every minute', () => {
  vm.runInContext('var originalCompile = compileCron; var compileCount = 0; compileCron = function(c) { compileCount++; return originalCompile(c); };', context);
  try {
    assert.equal(context.cronDue(['0 0 31 2 *', '0 0 30 2 *'], sunday - 86400000, sunday), null);
    assert.equal(context.compileCount, 2);
  } finally {
    vm.runInContext('compileCron = originalCompile;', context);
  }
});
