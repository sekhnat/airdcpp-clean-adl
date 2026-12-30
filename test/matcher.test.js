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

test('ignores exact paths only', () => {
  const matcher = createMatcher(
    [rule({ sourceType: 'Full Path' })],
    parseIgnoredPaths('/share/x/\r\n\r\n  /share/a b/x.nfo\n'),
  );
  matcher.add(directory());
  matcher.add(file({ path: '/share/a b/x.nfo' }));
  matcher.add(file({ path: '/share/x/x.nfo' }));

  assert.deepEqual(matcher.getResults(), {
    matched: 1,
    ignored: 2,
    categories: [{ category: 'Test', paths: ['/share/x/x.nfo'] }],
  });
});

test('lists each path once per category in rule order', () => {
  const matcher = createMatcher([rule({ category: 'B' }), rule({ category: 'A' }), rule({ category: 'B' })]);
  matcher.add(file({ path: '/2/x' }));
  matcher.add(file({ path: '/1/x' }));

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
