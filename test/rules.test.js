import assert from 'node:assert/strict';
import test from 'node:test';

import { parseRules } from '../src/rules.js';
import { rulesXml } from './helpers.js';

const search = ({ pattern = 'x', regex = 1, active = 1, min = -1, max = -1, unit = 'B' } = {}) => `<Search>
  <SearchString RegEx="${regex}">${pattern}</SearchString><SourceType>Filename</SourceType>
  <DestDirectory>&lt;  Test  &gt;</DestDirectory><AdlsComment/><IsActive>${active}</IsActive>
  <MaxSize>${max}</MaxSize><MinSize>${min}</MinSize><SizeType>${unit}</SizeType></Search>`;

const file = (...searches) =>
  `<?xml version="1.0"?>\r\n<ADLSearch><SearchGroup>${searches.join('')}</SearchGroup></ADLSearch>`;

test('parses the included rules', () => {
  const rules = parseRules(rulesXml);
  assert.equal(rules.length, 56);
  assert.equal(new Set(rules.map(({ category }) => category)).size, 34);
});

test('parses rule properties', () => {
  const [rule] = parseRules(file(search({ pattern: '(?i:a &amp; b)', min: 2, max: 3, unit: 'KiB' })));
  assert.equal(rule.category, '<  Test  >');
  assert.equal(rule.sourceType, 'Filename');
  assert.equal(rule.regex.source, '(?:a & b)');
  assert.deepEqual([rule.minSize, rule.maxSize], [2048, 3072]);
});

test('supports all size units', () => {
  const units = ['B', 'KiB', 'MiB', 'GiB'];
  const rules = parseRules(file(...units.map((unit) => search({ min: 1, unit }))));
  assert.deepEqual(rules.map(({ minSize }) => minSize), [1, 1024, 1024 ** 2, 1024 ** 3]);
  assert.ok(rules.every(({ maxSize }) => maxSize === -1));
});

test('keeps whitespace in patterns', () => {
  assert.equal(parseRules(file(search({ pattern: ' x ' })))[0].regex.source, ' x ');
});

test('skips inactive and non-regex entries', () => {
  assert.equal(parseRules(file(search(), search({ active: 0 }), search({ regex: 0 }))).length, 1);
});

test('rejects unusable files', () => {
  assert.throws(() => parseRules('<ADLSearch><SearchGroup></ADLSearch>'), /Invalid XML/);
  assert.throws(() => parseRules('not xml'), /./);
  assert.throws(() => parseRules('<Other/>'), /Not an ADLSearch.xml file/);
  assert.throws(() => parseRules('<ADLSearch/>'), /No active regex rules/);
  assert.throws(() => parseRules(file(search({ pattern: '(x' }))), /Invalid rule in category "<  Test  >"/);
  assert.throws(() => parseRules(file(search({ min: 'abc' }))), /invalid MinSize/);
});
