import assert from 'node:assert/strict';
import test from 'node:test';
import { isPlateAllowedByOddEvenRule } from '../lib/plate-parity.ts';

test('odd-even filter matches the last plate digit to the rental start-date day', () => {
  assert.equal(isPlateAllowedByOddEvenRule('B 2107 URL', '2026-12-07'), true);
  assert.equal(isPlateAllowedByOddEvenRule('B 2107 URL', '2026-12-08'), false);
  assert.equal(isPlateAllowedByOddEvenRule('B 2108 URL', '2026-12-08'), true);
});

test('odd-even filter rejects invalid dates and plates without digits', () => {
  assert.equal(isPlateAllowedByOddEvenRule('B URL', '2026-12-07'), false);
  assert.equal(isPlateAllowedByOddEvenRule('B 2107 URL', '2026-02-30'), false);
});
