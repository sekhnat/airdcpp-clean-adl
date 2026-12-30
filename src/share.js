// Reads the content of the share from the API
import { setImmediate as yieldToEventLoop } from 'node:timers/promises';

import { stripTrailingSeparator } from './matcher.js';

// The whole content of a directory is always requested at once: the application (at least up to 2.14.0)
// crashes if the start position isn't smaller than the item count, which can change at any time
const MAX_ITEMS = 2147483647;

// Number of items to process before letting other events run.
// The application kills extensions that don't respond to pings.
const CHUNK_SIZE = 1000;
const CONCURRENCY = 8;

// Returned by the API when the directory doesn't exist
const isInvalidRequest = ({ code }) => code === 400 || code === 422;

const toItem = ({ type, name, path, size }) => ({
  type: type.id,
  name,
  path: stripTrailingSeparator(path),
  size,
});

// Calls onItem for each file and directory inside the given real paths.
// Paths that aren't in share (anymore) are skipped and returned.
export const walkShare = async (socket, rootPaths, { onItem, signal }) => {
  const pending = [...rootPaths].reverse();
  const skippedPaths = [];

  // Returns null if the directory isn't in share
  const getContent = async (path) => {
    try {
      return await socket.post(`share/directories/by_real/content/0/${MAX_ITEMS}`, { path });
    } catch (e) {
      if (isInvalidRequest(e)) {
        return null;
      }

      throw e;
    }
  };

  const processDirectory = async (path) => {
    const content = await getContent(path);
    if (!content) {
      skippedPaths.push(path);
      return;
    }

    for (let start = 0; start < content.length && !signal?.aborted; start += CHUNK_SIZE) {
      for (const entry of content.slice(start, start + CHUNK_SIZE)) {
        onItem(toItem(entry));
        if (entry.type.id === 'directory') {
          pending.push(entry.path);
        }
      }

      await yieldToEventLoop();
    }
  };

  await new Promise((resolve, reject) => {
    let running = 0;
    let failed = false;

    const next = () => {
      while (running < CONCURRENCY && pending.length && !failed && !signal?.aborted) {
        running++;
        processDirectory(pending.pop())
          .then(() => {
            running--;
            next();
          })
          .catch((e) => {
            failed = true;
            reject(e);
          });
      }

      if (!running) {
        resolve();
      }
    };

    next();
  });

  return { skippedPaths };
};
