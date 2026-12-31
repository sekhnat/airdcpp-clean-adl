// The expected matches were generated with the original adlchecker.py from the same share content
import assert from 'node:assert/strict';
import test from 'node:test';

import { createMatcher } from '../src/matcher.js';
import { parseRules } from '../src/rules.js';
import { walkShare } from '../src/share.js';
import { createShareApi, expectedMatches, rulesXml, shareFixture } from './helpers.js';

test('finds the same matches as adlchecker.py', async () => {
  const api = createShareApi(shareFixture.roots);
  const matcher = createMatcher(parseRules(rulesXml));
  await walkShare({ post: async (...args) => api.getContent(...args) }, api.rootPaths, { onItems: matcher.add });

  const { categories } = matcher.getResults();
  assert.deepEqual(Object.fromEntries(categories.map(({ category, paths }) => [category, paths])), expectedMatches);
});
