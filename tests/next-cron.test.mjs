import test from 'node:test';
import assert from 'node:assert/strict';
import { nextRun } from '../tools/next-cron.mjs';

// Helper to create ISO string without milliseconds for readability
const iso = (s) => new Date(s).toISOString();

test('every minute', () => {
  const from = '2026-01-01T00:00:00.000Z';
  const expected = '2026-01-01T00:01:00.000Z';
  assert.equal(nextRun('* * * * *', from), expected);
});

test('specific minute', () => {
  const from = '2026-01-01T00:04:00.000Z';
  const expected = '2026-01-01T00:05:00.000Z';
  assert.equal(nextRun('5 * * * *', from), expected);
});

test('step minutes', () => {
  const from = '2026-01-01T00:16:00.000Z';
  const expected = '2026-01-01T00:30:00.000Z';
  assert.equal(nextRun('*/15 * * * *', from), expected);
});

test('list minutes', () => {
  const from = '2026-01-01T00:15:00.000Z';
  const expected = '2026-01-01T00:30:00.000Z';
  assert.equal(nextRun('0,30 * * * *', from), expected);
});

test('range minutes crossing hour', () => {
  const from = '2026-01-01T00:20:00.000Z';
  const expected = '2026-01-01T01:10:00.000Z';
  assert.equal(nextRun('10-20 * * * *', from), expected);
});

test('day of month or day of week rule', () => {
  // 0 0 1 * 0 => midnight on the 1st of month OR Sunday
  const from = '2026-01-01T00:00:00.000Z'; // Thursday
  const expected = '2026-01-04T00:00:00.000Z'; // Next Sunday
  assert.equal(nextRun('0 0 1 * 0', from), expected);
});

test('leap day handling', () => {
  const from = '2024-02-28T00:00:00.000Z';
  const expected = '2024-02-29T00:00:00.000Z';
  assert.equal(nextRun('0 0 29 2 *', from), expected);
});

test('month restriction', () => {
  const from = '2026-01-31T23:59:00.000Z';
  const expected = '2027-01-01T00:00:00.000Z';
  assert.equal(nextRun('0 0 * 1 *', from), expected);
});

test('invalid minute value throws', () => {
  assert.throws(() => nextRun('61 * * * *', '2026-01-01T00:00:00.000Z'), /Invalid/);
});

test('no match within five years throws', () => {
  // 31st of February never occurs
  assert.throws(() => nextRun('0 0 31 2 *', '2026-01-01T00:00:00.000Z'), /No matching time/);
});
