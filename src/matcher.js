// Matching of share items against the rules
//
// Item: { type: 'file' | 'directory', name, path, size }, directory paths have no trailing separator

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
export const createMatcher = (rules, ignoredPaths = new Set()) => {
  const categories = new Map(rules.map(({ category }) => [category, new Set()]));
  const ignored = new Map(rules.map(({ category }) => [category, new Set()]));

  const count = (map) => [...map.values()].reduce((total, paths) => total + paths.size, 0);

  return {
    add: (item) => {
      const target = ignoredPaths.has(item.path) ? ignored : categories;
      for (const rule of rules) {
        if (isMatch(rule, item)) {
          target.get(rule.category).add(item.path);
        }
      }
    },
    getResults: () => ({
      matched: count(categories),
      ignored: count(ignored),
      categories: [...categories]
        .filter(([, paths]) => paths.size)
        .map(([category, paths]) => ({ category, paths: [...paths].sort() })),
    }),
  };
};
