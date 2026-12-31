// Downloads filelists from other users
import fs from 'node:fs/promises';
import path from 'node:path';

// The application keeps retrying if the download fails, e.g. when there are no free slots
const IDLE_TIMEOUT = 5 * 60 * 1000;

const LIST_EXTENSIONS = ['.xml.bz2', '.xml'];

// Returns the information of a user that is able to send a filelist
export const findUser = async (socket, { cid, hub_url }) => {
  const user = await socket.post('users/search_hinted_user', { user: { cid, hub_url } });
  if (user.flags.includes('self')) {
    throw new Error("Own filelist can't be downloaded");
  }

  if (user.flags.includes('offline')) {
    throw new Error(`${user.nicks} is offline`);
  }

  return user;
};

// A list from an earlier download may exist with the other extension
const findListFile = async (target) => {
  const files = [];
  for (const extension of LIST_EXTENSIONS) {
    try {
      const file = target + extension;
      files.push({ file, modified: (await fs.stat(file)).mtimeMs });
    } catch (e) {
      if (e.code !== 'ENOENT') {
        throw e;
      }
    }
  }

  if (!files.length) {
    throw new Error(`The downloaded filelist was not found from ${target}`);
  }

  return files.sort((a, b) => b.modified - a.modified)[0].file;
};

const formatDate = (date) => {
  const pad = (value) => String(value).padStart(2, '0');
  const day = [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-');
  return `${day}_${[date.getHours(), date.getMinutes(), date.getSeconds()].map(pad).join('-')}`;
};

// Returns the name for keeping a downloaded list (<nick>.<CID>.xml or <nick>.<CID>.xml.bz2).
// The nick is taken from the file because the application has removed characters that aren't allowed in file names.
// The application recognizes the owner of a list from the CID at the end.
export const getSavedListName = (file, cid, date) => {
  const nick = path.basename(file).replace(/\.xml(\.bz2)?$/i, '').slice(0, -cid.length);
  return `${nick}${formatDate(date)}.${cid}.xml`;
};

// Downloads the full filelist and returns the path of the file, or null if the download was aborted
export const downloadFilelist = async (socket, { cid, hub_url }, { signal, idleTimeout = IDLE_TIMEOUT } = {}) => {
  // Targets of partial lists have a suffix after the CID
  const isListDownload = ({ download, user, target }) => download && user.cid === cid && target.endsWith(cid);

  let queueFileId = null;
  let lastError = null;
  let timer;
  let finish;
  const finished = new Promise((resolve) => {
    finish = resolve;
  });

  const startTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => finish({ timedOut: true }), idleTimeout);
  };

  const onTransfer = (handler) => (transfer) => {
    if (isListDownload(transfer)) {
      queueFileId = transfer.queue_file_id || queueFileId;
      handler(transfer);
    }
  };

  const listeners = {
    transfer_starting: () => clearTimeout(timer),
    transfer_completed: ({ target }) => finish({ target }),
    transfer_failed: ({ status }) => {
      lastError = status.str;
      startTimer();
    },
  };

  // Returns false if the download is still in the queue
  const removeFromQueue = async () => {
    try {
      if (!queueFileId) {
        const transfer = (await socket.get('transfers')).find(isListDownload);
        queueFileId = transfer?.queue_file_id;
      }

      if (!queueFileId) {
        return false;
      }

      await socket.post(`queue/files/${queueFileId}/remove`);
      return true;
    } catch (e) {
      socket.logger.error(`Failed to remove the filelist from queue: ${e.message}`);
      return false;
    }
  };

  const onAbort = () => finish({ aborted: true });
  const removeListeners = [];
  try {
    for (const [event, handler] of Object.entries(listeners)) {
      removeListeners.push(await socket.addListener('transfers', event, onTransfer(handler)));
    }

    if (signal?.aborted) {
      return null;
    }
    signal?.addEventListener('abort', onAbort);

    // The API has no method for only downloading a full list. Without a directory, this downloads the full list on disk.
    startTimer();
    await socket.post('filelists/match_queue', { user: { cid, hub_url } });

    const { target, timedOut } = await finished;
    if (target) {
      return await findListFile(target);
    }

    const removed = await removeFromQueue();
    const queueInfo = removed ? '' : ', it will remain in the download queue';
    if (timedOut) {
      throw new Error(`The filelist could not be downloaded (${lastError ?? 'no connection'})${queueInfo}`);
    }

    if (!removed) {
      throw new Error(`The download of the filelist could not be cancelled${queueInfo}`);
    }

    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    await Promise.allSettled(removeListeners.map((remove) => remove()));
  }
};
