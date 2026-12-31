import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';

import { downloadFilelist, findUser, getSavedListName } from '../src/download.js';

const user = { cid: 'CID1', hub_url: 'adcs://hub' };

let directory;
let target;
before(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'clean-adl-'));
  target = path.join(directory, 'Nick.CID1');
});
after(() => fs.rm(directory, { recursive: true }));

// onQueued is called with a function for firing transfer events after the list has been queued
const createSocket = ({ onQueued = () => {}, transfers = [], error } = {}) => {
  const listeners = new Map();
  const requests = [];

  const fire = (event, props) =>
    listeners.get(`transfer_${event}`)?.({
      download: true,
      user,
      target,
      queue_file_id: 7,
      size: 100,
      status: { str: event },
      ...props,
    });

  return {
    listeners,
    requests,
    logger: { error: () => {} },
    addListener: async (_apiModule, event, callback) => {
      listeners.set(event, callback);
      return async () => listeners.delete(event);
    },
    get: async (url) => {
      assert.equal(url, 'transfers');
      return transfers;
    },
    post: async (url, data) => {
      requests.push([url, data]);
      if (url === 'filelists/match_queue') {
        if (error) {
          throw error;
        }
        setImmediate(() => onQueued(fire));
      }
    },
  };
};

test('waits while other files are being downloaded from the user', async () => {
  await fs.writeFile(`${target}.xml.bz2`, '');
  const transfers = [{ download: true, user, target: '/downloads/file.rar', status: { id: 'running' } }];
  const socket = createSocket({
    transfers,
    onQueued: (fire) => setTimeout(() => fire('completed'), 100),
  });
  assert.equal(await downloadFilelist(socket, user, { idleTimeout: 20 }), `${target}.xml.bz2`);
});

test('rejected attempts do not extend the time', async () => {
  let attempts = 0;
  const socket = createSocket({
    onQueued: (fire) => {
      const timer = setInterval(() => {
        fire('starting', { size: -1 });
        fire('failed', { status: { str: 'No slots' } });
        if (++attempts === 40) {
          clearInterval(timer);
        }
      }, 10);
    },
  });
  await assert.rejects(downloadFilelist(socket, user, { idleTimeout: 50 }), /No slots/);
  assert.ok(attempts < 30, `${attempts} attempts`);
});

const removal = ['queue/files/7/remove', undefined];

test('returns the newest list file', async () => {
  await fs.writeFile(`${target}.xml`, '');
  await fs.utimes(`${target}.xml`, 1, 1);
  await fs.writeFile(`${target}.xml.bz2`, '');

  const socket = createSocket({ onQueued: (fire) => fire('completed') });
  assert.equal(await downloadFilelist(socket, user), `${target}.xml.bz2`);
  assert.deepEqual(socket.requests, [['filelists/match_queue', { user }]]);
  assert.equal(socket.listeners.size, 0);
});

test('ignores other transfers', async () => {
  const socket = createSocket({
    onQueued: (fire) => {
      fire('completed', { download: false });
      fire('completed', { user: { cid: 'CID2' } });
      fire('completed', { target: `${target}.partial[_]` });
      fire('completed', { target: '/downloads/file.rar' });
    },
  });
  await assert.rejects(downloadFilelist(socket, user, { idleTimeout: 20 }), /no connection.*remain in the download queue/);
});

test('failures are not final', async () => {
  const socket = createSocket({
    onQueued: (fire) => {
      fire('failed');
      fire('starting');
      // Longer than the timeout
      setTimeout(() => fire('completed'), 60);
    },
  });
  assert.equal(await downloadFilelist(socket, user, { idleTimeout: 20 }), `${target}.xml.bz2`);
});

test('gives up and cleans the queue when there is no progress', async () => {
  const socket = createSocket({ onQueued: (fire) => fire('failed', { status: { str: 'No slots' } }) });
  await assert.rejects(downloadFilelist(socket, user, { idleTimeout: 20 }), {
    message: 'The filelist could not be downloaded (No slots)',
  });
  assert.deepEqual(socket.requests.at(-1), removal);
  assert.equal(socket.listeners.size, 0);
});

test('can be aborted', async () => {
  const controller = new AbortController();
  const socket = createSocket({
    transfers: [{ download: true, user, target, queue_file_id: 7 }],
    onQueued: () => controller.abort(),
  });
  assert.equal(await downloadFilelist(socket, user, { signal: controller.signal }), null);
  assert.deepEqual(socket.requests.at(-1), removal);
  assert.equal(socket.listeners.size, 0);
});

test('reports queueing errors', async () => {
  const socket = createSocket({ error: new Error('Already queued') });
  await assert.rejects(downloadFilelist(socket, user), /Already queued/);
  assert.equal(socket.listeners.size, 0);
});

test('rejects users without a downloadable list', async () => {
  const find = (flags) => {
    const post = async (...args) => {
      assert.deepEqual(args, ['users/search_hinted_user', { user }]);
      return { ...user, nicks: 'Nick', flags };
    };
    return findUser({ post }, user);
  };
  assert.equal((await find(['asch'])).cid, user.cid);
  await assert.rejects(find(['offline']), /Nick is offline/);
  await assert.rejects(find(['self']), /Own filelist/);
});

test('adds the date in names of saved lists', () => {
  const date = new Date(2026, 0, 2, 3, 4, 5);
  const getName = (name) => getSavedListName(path.join(directory, name), 'CID1', date);
  assert.equal(getName('Nick.CID1.xml.bz2'), 'Nick.2026-01-02_03-04-05.CID1.xml');
  assert.equal(getName('[1.0] My.xml.Nick.CID1.xml'), '[1.0] My.xml.Nick.2026-01-02_03-04-05.CID1.xml');
  assert.equal(getName('CID1.xml.bz2'), '2026-01-02_03-04-05.CID1.xml');
});
