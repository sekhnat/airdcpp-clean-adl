import assert from 'node:assert/strict';
import test from 'node:test';

import { runWithTimeout, withDeadline } from '../src/time-limit.js';

test('interrupts regexes', () => {
  const start = performance.now();
  assert.equal(
    runWithTimeout(() => /^(?:a+)+$/.test(`${'a'.repeat(50)}!`), 50),
    false,
  );
  assert.ok(performance.now() - start < 2000);
});

test('passes errors and completed runs through', () => {
  let count = 0;
  assert.equal(
    runWithTimeout(() => count++, 50),
    true,
  );
  assert.equal(count, 1);
  assert.throws(
    () =>
      runWithTimeout(() => {
        throw new Error('Test');
      }, 50),
    /Test/,
  );
});

test('uses the fallback when there is no answer in time', async () => {
  assert.equal(await withDeadline(Promise.resolve(false), 50, true), false);
  assert.equal(await withDeadline(new Promise(() => {}), 10, true), true);
  assert.equal(await withDeadline(Promise.reject(new Error('Test')), 50, true), true);
});
