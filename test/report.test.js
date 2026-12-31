import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { formatReport, saveReport } from '../src/report.js';

const base = {
  date: new Date(0),
  target: 'the whole share',
  rulesSource: 'included rules',
  ruleCount: 56,
  itemCount: 10,
  results: { matched: 2, ignored: 1, categories: [{ category: '<  A  >', paths: ['/a', '/b'] }], slowRules: [] },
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

test('lists rules that were too slow', () => {
  const slowRules = [{ category: 'B', pattern: 'x'.repeat(200), paths: ['/c'], disabled: true }];
  const text = formatReport({ ...base, results: { ...base.results, slowRules } });
  assert.match(
    text,
    /\n\nNot checked with a rule of B because it was too slow \(x{100}\.{3}\):\n\/c\nThe rule wasn't used .*\n$/,
  );
});

test('shortens reports that are too large and saves all of them', async () => {
  const paths = Array.from({ length: 300000 }, (_, i) => `/share/${'ä'.repeat(20)}/${i}.rar`);
  const report = { ...base, results: { ...base.results, matched: paths.length, categories: [{ category: 'A', paths }] } };
  assert.equal(formatReport(report), null);

  const short = formatReport({ ...report, fullReport: '/logs/full.txt' });
  assert.match(short, /the full report is in \/logs\/full\.txt\n/);
  assert.ok(short.endsWith(`${paths[999]}\n... and 299000 more\n`));

  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'clean-adl-'));
  try {
    const file = path.join(directory, 'report.txt');
    await saveReport(file, report);
    const lines = (await fs.readFile(file, 'utf8')).split('\n');
    assert.deepEqual(lines.slice(lines.indexOf('A') + 1, -1), paths);
  } finally {
    await fs.rm(directory, { recursive: true });
  }
});

test('handles a large number of matches in a category', () => {
  const paths = Array.from({ length: 200000 }, (_, i) => `/${i}`);
  const report = { ...base, results: { ...base.results, categories: [{ category: 'A', paths }] } };
  assert.ok(formatReport(report).endsWith('/199999\n'));
});
