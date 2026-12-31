import assert from 'node:assert/strict';
import test from 'node:test';

import { walkShare } from '../src/share.js';
import { createShareApi } from './helpers.js';

const manyFiles = (count) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`dir/${i}.rar`, i]));

const walk = async (roots, { api = createShareApi(roots), post, ...options } = {}) => {
  const items = [];
  const socket = { post: post ?? (async (...args) => api.getContent(...args)) };
  const result = await walkShare(socket, api.rootPaths, {
    onItems: async (batch) => items.push(...batch),
    ...options,
  });
  return { items, ...result };
};

test('lists all files and directories without the roots', async () => {
  const { items, skippedPaths } = await walk([{ name: 'A', files: { 'd/e/f.nfo': 5 } }, { name: 'Empty', files: {} }]);
  assert.deepEqual(items, [
    { type: 'directory', name: 'd', path: '/A/d', size: 0 },
    { type: 'directory', name: 'e', path: '/A/d/e', size: 0 },
    { type: 'file', name: 'f.nfo', path: '/A/d/e/f.nfo', size: 5 },
  ]);
  assert.deepEqual(skippedPaths, []);
});

test('reads large directories without using a start position', async () => {
  const roots = [{ name: 'A', files: manyFiles(2000) }];
  const api = createShareApi(roots);
  const { items } = await walk(roots, {
    post: async (url, data) => {
      assert.match(url, /\/content\/0\/\d+$/);
      return api.getContent(url, data);
    },
  });
  assert.equal(new Set(items.map(({ path }) => path)).size, 2001);
});

test('reports directories that are not in share', async () => {
  const roots = [{ name: 'A', files: { 'gone/a': 1, 'ok/b': 1 } }];
  const api = createShareApi(roots);
  api.directories.delete('/A/gone/');

  const { items, skippedPaths } = await walk(roots, { api });
  assert.deepEqual(skippedPaths, ['/A/gone/']);
  assert.ok(items.some(({ path }) => path === '/A/ok/b'));
});

test('other errors stop the walk', async () => {
  const roots = [{ name: 'A', files: { 'a/1': 1, 'b/1': 1 } }];
  const post = async () => {
    throw Object.assign(new Error('Permission denied'), { code: 403 });
  };
  await assert.rejects(walk(roots, { post }), /Permission denied/);
});

test('can be aborted', async () => {
  const roots = [{ name: 'A', files: Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`${i}/f`, 1])) }];
  const api = createShareApi(roots);
  const controller = new AbortController();
  let requests = 0;

  await walk(roots, {
    signal: controller.signal,
    post: async (...args) => {
      if (++requests === 5) {
        controller.abort();
      }
      return api.getContent(...args);
    },
  });
  assert.ok(requests < 20, `${requests} requests`);
});
