import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';

import { isFilelistName, saveAsXml, walkFilelist } from '../src/filelist.js';
import { createMatcher } from '../src/matcher.js';
import { parseRules } from '../src/rules.js';
import { createFilelistXml, expectedMatches, rulesXml, shareFixture } from './helpers.js';

const listing = (content) => `<?xml version="1.0"?><FileListing Version="1" Base="/">${content}</FileListing>`;

let directory;
before(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'clean-adl-'));
});
after(() => fs.rm(directory, { recursive: true }));

const walk = async (content, options) => {
  const file = path.join(directory, 'list.xml');
  await fs.writeFile(file, content);
  return walkFile(file, options);
};

const walkFile = async (file, options) => {
  const items = [];
  const result = await walkFilelist(file, { onItems: async (batch) => items.push(...batch), ...options });
  return { items, paths: items.map((item) => item.path), ...result };
};

test('finds the same matches as in own share', async () => {
  const file = path.join(directory, 'share.xml');
  await fs.writeFile(file, createFilelistXml(shareFixture.roots));

  const matcher = createMatcher(parseRules(rulesXml));
  await walkFilelist(file, { onItems: matcher.add });
  const matches = Object.fromEntries(matcher.getResults().categories.map(({ category, paths }) => [category, paths]));

  // Share roots are regular directories in filelists, so they can match as well
  const roots = new Set(shareFixture.roots.map(({ name }) => `/${name}`));
  for (const [category, paths] of Object.entries(matches)) {
    matches[category] = paths.filter((p) => !roots.has(p));
    if (!matches[category].length) {
      delete matches[category];
    }
  }
  assert.deepEqual(matches, expectedMatches);
});

test('lists files and directories', async () => {
  const { items, skippedPaths } = await walk(
    listing('<Directory Name="A &amp; B"><File Name="f.nfo" Size="5" TTH="X"/><Directory Name="Empty"/></Directory>'),
  );
  assert.deepEqual(items, [
    { type: 'directory', name: 'A & B', path: '/A & B', size: 0 },
    { type: 'file', name: 'f.nfo', path: '/A & B/f.nfo', size: 5 },
    { type: 'directory', name: 'Empty', path: '/A & B/Empty', size: 0 },
  ]);
  assert.deepEqual(skippedPaths, []);
});

test('reads compressed lists', async () => {
  const { paths } = await walkFile(new URL('fixtures/files.xml.bz2', import.meta.url).pathname);
  assert.equal(paths.length, 30001);
  assert.equal(paths.at(-1), '/Tést/fïle 29999.rar');
});

test('rejects damaged compressed lists', async () => {
  const content = await fs.readFile(new URL('fixtures/files.xml.bz2', import.meta.url));
  const file = path.join(directory, 'damaged.xml.bz2');

  for (const length of [2, 1000, content.length - 20, content.length - 2]) {
    await fs.writeFile(file, content.subarray(0, length));
    await assert.rejects(walkFile(file), `length ${length}`);
  }

  const changed = Buffer.from(content);
  changed[5000] ^= 0xff;
  await fs.writeFile(file, changed);
  await assert.rejects(walkFile(file));
});

test('handles multi-byte characters at chunk boundaries', async () => {
  const names = Array.from({ length: 20000 }, (_, i) => `ääkkönen €${'x'.repeat(i % 7)}${i}`);
  const { items } = await walk(listing(names.map((name) => `<File Name="${name}" Size="1"/>`).join('')));
  assert.deepEqual(
    items.map(({ name }) => name),
    names,
  );
});

test('can be limited to directories', async () => {
  const content = listing(
    '<Directory Name="A"><Directory Name="B"><File Name="1" Size="1"/></Directory>' +
      '<Directory Name="B2"><File Name="2" Size="1"/></Directory></Directory>',
  );
  assert.deepEqual((await walk(content, { directories: ['/A/B/'] })).paths, ['/A/B', '/A/B/1']);
  assert.equal((await walk(content, { directories: ['/'] })).paths.length, 5);
  await assert.rejects(walk(content, { directories: ['/C/'] }), /were not found/);
});

test('reports directories without content information', async () => {
  const content = listing('<Directory Name="A" Incomplete="1"/><Directory Name="B" Incomplete="0"/>');
  assert.deepEqual((await walk(content)).skippedPaths, ['/A']);
  assert.deepEqual((await walk(content, { directories: ['/B/'] })).skippedPaths, []);
});

test('replaces control characters', async () => {
  const { paths } = await walk(listing('<File Name="a&#10;/fake&#x2028;\u001b" Size="1"/>'));
  assert.deepEqual(paths, ['/a\ufffd/fake\ufffd\ufffd']);
});

test('skips paths that are too long', async () => {
  const name = 'x'.repeat(3000);
  const { paths, skippedPaths } = await walk(
    listing(
      `<Directory Name="${name}"><Directory Name="${name}"><File Name="1" Size="1"/></Directory></Directory>` +
        '<File Name="2" Size="1"/>',
    ),
  );
  assert.deepEqual(paths, [`/${name}`, '/2']);
  assert.deepEqual(skippedPaths, [`/${'x'.repeat(199)}...`]);
});

test('rejects files that are not complete filelists', async () => {
  await assert.rejects(walk(''), /Not a filelist/);
  await assert.rejects(walk('<ADLSearch/>'), /Not a filelist/);
  await assert.rejects(walk('<FileListing><Directory Name="A">'), /Invalid XML/);
  await assert.rejects(walk('<FileListing><Directory Name="A"></FileListing>'), /Invalid XML/);
  await assert.rejects(walk(listing('<Directory/>')), /Name is missing/);
  await assert.rejects(walkFile(path.join(directory, 'missing.xml')), { code: 'ENOENT' });
});

test('can be aborted', async () => {
  const controller = new AbortController();
  let count = 0;
  await walk(listing('<File Name="a" Size="1"/>'.repeat(50000)), {
    signal: controller.signal,
    onItems: async (items) => {
      count += items.length;
      controller.abort();
    },
  });
  assert.ok(count > 0 && count < 10000, `${count} items`);
});

test('recognizes filelists by name', () => {
  assert.ok(['/a/x.xml', '/a/x.xml.bz2', 'C:\\X.XML.BZ2'].every(isFilelistName));
  assert.ok(!['/etc/passwd', '/a/x.bz2', '/a/xml'].some(isFilelistName));
});

const compressedList = new URL('fixtures/files.xml.bz2', import.meta.url).pathname;

const assertNotSaved = async (target) => {
  const files = await fs.readdir(path.dirname(target));
  assert.deepEqual(
    files.filter((name) => name.startsWith(path.basename(target))),
    [],
  );
};

test('saves compressed lists as xml', async () => {
  const target = path.join(directory, 'saved.xml');
  const size = await saveAsXml(compressedList, target);

  const content = await fs.readFile(target);
  assert.equal(content.length, size);
  // SHA-256 of the content that the fixture was created from
  assert.equal(
    createHash('sha256').update(content).digest('hex'),
    'e729b43daaf00f63e5d519f186fc542f256d3045053e94cffc8bdfac6bf5b5f0',
  );
  await assert.rejects(fs.access(`${target}.part`));
});

test('saves xml lists without changes', async () => {
  const source = path.join(directory, 'source.xml');
  const target = path.join(directory, 'copy.xml');
  const content = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(listing('ä\r\n'.repeat(50000)))]);
  await fs.writeFile(source, content);

  assert.equal(await saveAsXml(source, target), content.length);
  assert.ok(content.equals(await fs.readFile(target)));
});

test('leaves no files behind if saving fails', async () => {
  const target = path.join(directory, 'failed.xml');

  const damaged = path.join(directory, 'incomplete.xml.bz2');
  await fs.writeFile(damaged, (await fs.readFile(compressedList)).subarray(0, -20));
  await assert.rejects(saveAsXml(damaged, target));
  await assertNotSaved(target);

  await assert.rejects(saveAsXml(compressedList, target, { maxSize: 100000 }), /too large/);
  await assertNotSaved(target);

  await assert.rejects(saveAsXml(path.join(directory, 'missing.xml'), target), { code: 'ENOENT' });
  await assertNotSaved(target);

  assert.equal(await saveAsXml(compressedList, target, { signal: AbortSignal.abort() }), null);
  await assertNotSaved(target);
});

test("doesn't replace existing files when saving", async () => {
  const target = path.join(directory, 'existing.xml');
  await fs.writeFile(target, 'old');
  await assert.rejects(saveAsXml(compressedList, target), /exists already/);
  assert.equal(await fs.readFile(target, 'utf8'), 'old');

  // Belongs to someone else
  const other = path.join(directory, 'other.xml');
  await fs.writeFile(`${other}.part`, 'old');
  await assert.rejects(saveAsXml(compressedList, other), { code: 'EEXIST' });
  assert.equal(await fs.readFile(`${other}.part`, 'utf8'), 'old');
});
