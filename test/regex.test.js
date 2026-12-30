import assert from 'node:assert/strict';
import test from 'node:test';

import { compileRegex, expandCase } from '../src/regex.js';
import { parseRules } from '../src/rules.js';
import { createShareApi, rulesXml, shareFixture } from './helpers.js';

const expanded = (pattern) => new RegExp(expandCase(pattern));

test('keeps case-sensitive groups case-sensitive', () => {
  for (const regex of [compileRegex('foo-(?-i:BAR)-baz'), expanded('foo-(?-i:BAR)-baz')]) {
    assert.ok(regex.test('FOO-BAR-Baz'));
    assert.ok(!regex.test('foo-bar-baz'));
  }
});

test('restores the case mode after a group', () => {
  const regex = expanded('(?-i:A(?i:b)c)(d)');
  assert.ok(regex.test('ABcD'));
  assert.ok(!regex.test('abcd'));
  assert.ok(!regex.test('AbCd'));
});

test('expands character classes', () => {
  assert.ok(expanded('^[a-f0-9]+$').test('0aF'));
  assert.ok(expanded('^[^a-z]$').test('1'));
  assert.ok(!expanded('^[^a-z]$').test('Q'));
  assert.ok(expanded('^[-._a]$').test('-'));
  assert.ok(expanded('^[-._a]$').test('A'));
  assert.ok(!expanded('^[-._a]$').test('B'));
  assert.ok(expanded('^[a-]$').test('-'));
  assert.ok(expanded('^[\\]a]$').test(']'));
  assert.ok(expanded('^[\\w-]$').test('-'));
});

test('leaves escapes and group syntax alone', () => {
  assert.ok(expanded('^\\x25\\d\\s(?<!a)(?<name>b)\\k<name>$').test('%1 Bb') === false);
  assert.ok(expanded('^\\x25\\d\\s(?<name>b)\\k<name>$').test('%1 BB'));
  assert.ok(expanded('^\\x61$').test('A'));
});

test('throws for invalid patterns', () => {
  assert.throws(() => compileRegex('(foo'), SyntaxError);
  assert.throws(() => compileRegex('(?-i:foo'), SyntaxError);
});

test('expanded versions of all rules match the same names as the originals', () => {
  const api = createShareApi(shareFixture.roots);
  const items = [...api.directories.values()].flatMap((content) => [...content.values()]);
  const texts = items.flatMap(({ name, path }) => [name, path]);
  const variants = texts.flatMap((text) => [text, text.toUpperCase(), text.toLowerCase()]);

  for (const { regex } of parseRules(rulesXml)) {
    // Case-sensitive groups can't be compared this way, those are covered by the parity test
    if (regex.source.includes('(?-i:') || !regex.flags.includes('i')) {
      continue;
    }

    const converted = expanded(regex.source);
    for (const text of variants) {
      assert.equal(converted.test(text), regex.test(text), `${regex.source}: ${text}`);
    }
  }
});

test('native and expanded case-sensitive groups are equal', (t) => {
  const pattern = '[-._](?:HC|(?-i:BLUR(?:RED)?)|(?-i:CAM))[-._](?:.+[-._])?(?:[hx]\\.?26[45]|XviD)[-._]';
  let native;
  try {
    native = new RegExp(pattern, 'i');
  } catch {
    t.skip('not supported by this Node.js version');
    return;
  }

  const converted = expanded(pattern);
  for (const word of ['HC', 'hc', 'BLUR', 'Blur', 'BLURRED', 'BLURred', 'CAM', 'cam']) {
    for (const codec of ['x264', 'X.265', 'XVID', 'mp4']) {
      const text = `Movie.${word}.1080p.${codec}-GRP`;
      assert.equal(converted.test(text), native.test(text), text);
    }
  }
});
