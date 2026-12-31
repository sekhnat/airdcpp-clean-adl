// Matching of share items against the rules
//
// Item: { type: 'file' | 'directory', name, path, size }, directory paths have no trailing separator
import { setImmediate as yieldToEventLoop } from 'node:timers/promises';

import { runWithTimeout } from './time-limit.js';

// Time to spend on matching before letting other events run
const SLICE_DURATION = 100;

// Maximum time for matching a single item against a single rule. Normally it takes microseconds.
const MATCH_TIMEOUT = 1000;

// Rules that are too slow for this many items aren't used for the rest of the scan
const MAX_SLOW_ITEMS = 5;

export const stripTrailingSeparator = (path) => path.replace(/[\\/]+$/, '');

const matchesSource = ({ sourceType }, { type }) => {
  switch (sourceType) {
    case 'Filename':
      return type === 'file';
    case 'Directory':
      return type === 'directory';
    case 'Full Path':
      return true;
    default:
      return false;
  }
};

const matchesSize = ({ minSize, maxSize }, { type, size }) =>
  type === 'directory' || ((minSize === -1 || size >= minSize) && (maxSize === -1 || size <= maxSize));

export const isMatch = (rule, item) =>
  matchesSource(rule, item) &&
  matchesSize(rule, item) &&
  rule.regex.test(rule.sourceType === 'Full Path' ? item.path : item.name);

// One path per line, only exact paths are ignored (not the content of directories)
export const parseIgnoredPaths = (text) =>
  new Set(
    (text ?? '')
      .split(/\r?\n/)
      .map((line) => stripTrailingSeparator(line.trim()))
      .filter(Boolean),
  );

// Collects matching paths by category, in the order of the rules
export const createMatcher = (rules, ignoredPaths = new Set(), { matchTimeout = MATCH_TIMEOUT } = {}) => {
  const categories = new Map(rules.map(({ category }) => [category, new Set()]));
  const ignored = new Map(rules.map(({ category }) => [category, new Set()]));

  // Paths that couldn't be matched in time by rule
  const slowRules = new Map();

  const count = (map) => [...map.values()].reduce((total, paths) => total + paths.size, 0);
  const isDisabled = (rule) => slowRules.get(rule)?.length >= MAX_SLOW_ITEMS;

  return {
    add: async (items, signal) => {
      let itemIndex = 0;
      let ruleIndex = 0;
      let retrying = false;

      // Can be interrupted at any point and continues from the same rule
      const run = () => {
        const end = performance.now() + SLICE_DURATION;
        while (itemIndex < items.length && performance.now() < end) {
          const item = items[itemIndex];
          const target = ignoredPaths.has(item.path) ? ignored : categories;
          for (; ruleIndex < rules.length; ruleIndex++) {
            const rule = rules[ruleIndex];
            if (!isDisabled(rule) && isMatch(rule, item)) {
              target.get(rule.category).add(item.path);
            }
            retrying = false;
          }

          ruleIndex = 0;
          itemIndex++;
        }
      };

      while (itemIndex < items.length && !signal?.aborted) {
        if (!runWithTimeout(run, SLICE_DURATION + matchTimeout)) {
          // Try again once, in case that the whole system was slow
          if (retrying) {
            const rule = rules[ruleIndex];
            slowRules.set(rule, [...(slowRules.get(rule) ?? []), items[itemIndex].path]);
            ruleIndex++;
          }
          retrying = !retrying;
        }

        await yieldToEventLoop();
      }
    },
    getResults: () => ({
      matched: count(categories),
      ignored: count(ignored),
      categories: [...categories]
        .filter(([, paths]) => paths.size)
        .map(([category, paths]) => ({ category, paths: [...paths].sort() })),
      slowRules: [...slowRules].map(([rule, paths]) => ({
        category: rule.category,
        pattern: rule.regex.source,
        paths,
        disabled: isDisabled(rule),
      })),
    }),
  };
};
