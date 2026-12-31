import assert from 'node:assert/strict';
import test from 'node:test';

import { createMatcher, isMatch, parseIgnoredPaths } from '../src/matcher.js';

const rule = (props) => ({ category: 'Test', sourceType: 'Filename', regex: /x/i, minSize: -1, maxSize: -1, ...props });
const file = (props) => ({ type: 'file', name: 'x.nfo', path: '/share/dir/x.nfo', size: 10, ...props });
const directory = (props) => ({ type: 'directory', name: 'x', path: '/share/x', size: 10, ...props });

test('matches by source type', () => {
  assert.ok(isMatch(rule(), file()));
  assert.ok(!isMatch(rule(), directory()));
  assert.ok(isMatch(rule({ sourceType: 'Directory' }), directory()));
  assert.ok(!isMatch(rule({ sourceType: 'Directory' }), file()));
  assert.ok(isMatch(rule({ sourceType: 'Full Path', regex: /share.*x/ }), file()));
  assert.ok(isMatch(rule({ sourceType: 'Full Path', regex: /share.*x$/ }), directory()));
  assert.ok(!isMatch(rule({ regex: /share/ }), file()));
  assert.ok(!isMatch(rule({ sourceType: 'TTH' }), file()));
});

test('size limits are inclusive and only used for files', () => {
  const limited = rule({ minSize: 10, maxSize: 20 });
  assert.deepEqual([9, 10, 20, 21].map((size) => isMatch(limited, file({ size }))), [false, true, true, false]);
  assert.ok(isMatch(rule({ sourceType: 'Directory', minSize: 100 }), directory()));
});

test('ignores exact paths only', async () => {
  const matcher = createMatcher(
    [rule({ sourceType: 'Full Path' })],
    parseIgnoredPaths('/share/x/\r\n\r\n  /share/a b/x.nfo\n'),
  );
  await matcher.add([directory(), file({ path: '/share/a b/x.nfo' }), file({ path: '/share/x/x.nfo' })]);

  assert.deepEqual(matcher.getResults(), {
    matched: 1,
    ignored: 2,
    categories: [{ category: 'Test', paths: ['/share/x/x.nfo'] }],
    slowRules: [],
  });
});

test('lists each path once per category in rule order', async () => {
  const matcher = createMatcher([rule({ category: 'B' }), rule({ category: 'A' }), rule({ category: 'B' })]);
  await matcher.add([file({ path: '/2/x' })]);
  await matcher.add([file({ path: '/1/x' })]);

  const { matched, categories } = matcher.getResults();
  assert.equal(matched, 4);
  assert.deepEqual(categories, [
    { category: 'B', paths: ['/1/x', '/2/x'] },
    { category: 'A', paths: ['/1/x', '/2/x'] },
  ]);
});

test('handles missing ignored paths', () => {
  assert.equal(parseIgnoredPaths(null).size, 0);
  assert.equal(parseIgnoredPaths('').size, 0);
});

// Takes ages for names with a lot of "a" characters
const slowRule = (props) => rule({ category: 'Slow', regex: /^(?:a+)+$/, ...props });
const slowFile = (path) => file({ name: `${'a'.repeat(50)}!x`, path });

test('interrupts rules that are too slow', async () => {
  const matcher = createMatcher([rule({ category: 'A' }), slowRule(), rule({ category: 'B' })], undefined, {
    matchTimeout: 50,
  });

  let lastTick = performance.now();
  let maxDelay = 0;
  const timer = setInterval(() => {
    maxDelay = Math.max(maxDelay, performance.now() - lastTick);
    lastTick = performance.now();
  }, 5);
  await matcher.add([file({ path: '/1' }), slowFile('/2'), file({ path: '/3' })]);
  clearInterval(timer);

  // Other rules and items aren't affected
  const { categories, slowRules } = matcher.getResults();
  assert.deepEqual(categories, [
    { category: 'A', paths: ['/1', '/2', '/3'] },
    { category: 'B', paths: ['/1', '/2', '/3'] },
  ]);
  assert.deepEqual(slowRules, [{ category: 'Slow', pattern: '^(?:a+)+$', paths: ['/2'], disabled: false }]);
  assert.ok(maxDelay < 1000, `blocked for ${maxDelay} ms`);
});

test('disables rules that are slow repeatedly', async () => {
  const matcher = createMatcher([slowRule(), rule()], undefined, { matchTimeout: 10 });
  const items = Array.from({ length: 20 }, (_, i) => slowFile(`/${i}`));
  await matcher.add(items);

  const { matched, slowRules } = matcher.getResults();
  assert.equal(matched, 20);
  assert.deepEqual(
    slowRules.map(({ paths, disabled }) => [paths.length, disabled]),
    [[5, true]],
  );
});

test('matching can be aborted', async () => {
  const matcher = createMatcher([slowRule()], undefined, { matchTimeout: 10 });
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 50);
  await matcher.add([slowFile('/1'), slowFile('/2'), slowFile('/3'), slowFile('/4')], controller.signal);
  assert.ok((matcher.getResults().slowRules[0]?.paths.length ?? 0) < 4);
});

test('concurrent batches are matched completely', async () => {
  const matcher = createMatcher([rule()]);
  const createBatch = (name) => Array.from({ length: 20000 }, (_, i) => file({ path: `/${name}/${i}` }));
  await Promise.all(['a', 'b', 'c'].map((name) => matcher.add(createBatch(name))));
  assert.equal(matcher.getResults().matched, 60000);
});
