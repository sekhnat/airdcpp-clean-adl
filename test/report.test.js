import assert from 'node:assert/strict';
import test from 'node:test';

import { formatReport } from '../src/report.js';

const base = {
  date: new Date(0),
  target: 'the whole share',
  rulesSource: 'included rules',
  ruleCount: 56,
  itemCount: 10,
  results: { matched: 2, ignored: 1, categories: [{ category: '<  A  >', paths: ['/a', '/b'] }] },
  skippedPaths: [],
  skippedReason: 'no longer in share',
  duration: 1234,
};

test('formats the report', () => {
  assert.equal(
    formatReport(base),
    `Clean ADL scan of the whole share

> Date:        1970-01-01T00:00:00.000Z
> Rules:       56 (included rules)
> Scanned:     10 entries
> Matched:     3 entries
> Ignored:     1 entries
> Time spent:  1.23 seconds

<  A  >
/a
/b
`,
  );
});

test('lists skipped directories', () => {
  assert.match(formatReport({ ...base, skippedPaths: ['/x/'] }), /\n\nNot scanned \(no longer in share\):\n\/x\/\n$/);
});
