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
