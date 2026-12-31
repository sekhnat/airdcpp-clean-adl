// Reads downloaded filelists (.xml or .xml.bz2)
//
// The content comes from other users, so it can't be trusted
import fs from 'node:fs';
import { setImmediate as yieldToEventLoop } from 'node:timers/promises';

import sax from 'sax';
import bitIterator from 'unbzip2-stream/lib/bit_iterator.js';
import bzip2 from 'unbzip2-stream/lib/bzip2.js';

import { stripTrailingSeparator } from './matcher.js';

const CHUNK_SIZE = 64 * 1024;

// The time needed for matching depends on the length of the path
const MAX_PATH_LENGTH = 4096;

// Even a tiny compressed file could fill the disk
const MAX_SAVED_SIZE = 2 * 1024 ** 3;

export const isFilelistName = (path) => /\.xml(\.bz2)?$/i.test(path);

// Control characters could be used for adding fake lines in the report
export const sanitizeName = (name) => name.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '\ufffd');

// Collects the output of a single bzip2 block. The size of the output isn't known in advance.
const createBlockOutput = () => {
  let buffer = Buffer.allocUnsafe(1024 * 1024);
  let length = 0;
  return {
    write: (byte) => {
      if (length === buffer.length) {
        buffer = Buffer.concat([buffer], buffer.length * 2);
      }
      buffer[length++] = byte;
    },
    getContent: () => buffer.subarray(0, length),
  };
};

// Decompresses one block at a time, so that a tiny file with a huge content can't block the process
async function* readBzip2(file) {
  const input = await fs.promises.readFile(file);
  const buffers = [input];
  const bits = bitIterator(() => {
    if (!buffers.length) {
      throw new Error('The file is incomplete');
    }
    return buffers.shift();
  });

  while (bits.bytesRead < input.length) {
    const blockSize = 100000 * bzip2.header(bits);
    let crc = 0;
    while (crc !== null) {
      const output = createBlockOutput();
      crc = bzip2.decompress(bits, output.write, new Int32Array(blockSize), blockSize, crc);

      const content = output.getContent();
      for (let start = 0; start < content.length; start += CHUNK_SIZE) {
        yield content.subarray(start, start + CHUNK_SIZE);
      }
    }
  }
}

const readContent = (file) =>
  /\.bz2$/i.test(file) ? readBzip2(file) : fs.createReadStream(file, { highWaterMark: CHUNK_SIZE });

// Returns a function for checking whether the path should be scanned
const createDirectoryFilter = (directories) => {
  if (!directories) {
    return () => true;
  }

  const wanted = directories.map((path) => sanitizeName(stripTrailingSeparator(path)));
  return (path) => wanted.some((directory) => path === directory || path.startsWith(`${directory}/`));
};

const createParser = ({ onItem, isWanted, onSkipped }) => {
  const parser = sax.parser(true);

  // Paths of the open directories, null if the path was too long
  const parents = [];
  let state = 'start';

  // Returns null if the item can't be scanned
  const getPath = (name) => {
    const parent = parents.length ? parents[parents.length - 1] : '';
    if (parent === null) {
      return null;
    }

    const path = `${parent}/${name}`;
    if (path.length > MAX_PATH_LENGTH) {
      if (isWanted(path)) {
        onSkipped(`${path.slice(0, 200)}...`);
      }
      return null;
    }

    return path;
  };

  const addItem = (type, name, size) => {
    const path = getPath(name);
    const wanted = path !== null && isWanted(path);
    if (wanted) {
      onItem({ type, name, path, size });
    }

    return { path, wanted };
  };

  parser.onopentag = ({ name: tag, attributes }) => {
    if (state !== 'listing') {
      if (tag !== 'FileListing') {
        throw new Error('Not a filelist');
      }
      state = 'listing';
      return;
    }

    if (tag !== 'Directory' && tag !== 'File') {
      return;
    }

    const name = sanitizeName(attributes.Name ?? '');
    if (!name) {
      throw new Error(`Name is missing on line ${parser.line + 1}`);
    }

    if (tag === 'Directory') {
      const { path, wanted } = addItem('directory', name, 0);
      if (wanted && attributes.Incomplete === '1') {
        onSkipped(path);
      }
      parents.push(path);
      return;
    }

    // The application ignores files without a size as well
    const size = Number(attributes.Size || NaN);
    if (Number.isFinite(size)) {
      addItem('file', name, size);
    }
  };

  parser.onclosetag = (tag) => {
    if (tag === 'Directory') {
      parents.pop();
    }
  };

  parser.onerror = (e) => {
    throw new Error(`Invalid XML: ${e.message.replaceAll('\n', ', ')}`);
  };

  return {
    write: (text) => parser.write(text),
    close: () => {
      if (state !== 'listing') {
        throw new Error('Not a filelist');
      }
      parser.close();
    },
  };
};

// Calls onItems for the files and directories in the list and waits for it to finish. The items can be limited to the
// given directories and their content.
// Directories without content information and paths that are too long are skipped and returned.
export const walkFilelist = async (file, { onItems, signal, directories }) => {
  const skippedPaths = [];

  let hasItems = false;
  let items = [];
  const parser = createParser({
    onItem: (item) => items.push(item),
    isWanted: createDirectoryFilter(directories),
    onSkipped: (path) => skippedPaths.push(path),
  });

  const processItems = async () => {
    hasItems ||= items.length > 0;
    await onItems(items);
    items = [];
    await yieldToEventLoop();
  };

  const decoder = new TextDecoder();
  for await (const chunk of readContent(file)) {
    if (signal?.aborted) {
      return { skippedPaths };
    }

    parser.write(decoder.decode(chunk, { stream: true }));
    await processItems();
  }

  parser.write(decoder.decode());
  parser.close();
  await processItems();

  // The list may have been changed after the directories were selected
  if (directories && !hasItems) {
    throw new Error('The selected directories were not found in the filelist');
  }

  return { skippedPaths };
};

const exists = (path) =>
  fs.promises.access(path).then(
    () => true,
    () => false,
  );

// Saves the list as an uncompressed file and returns the size, or null if saving was aborted.
// The target won't exist before the whole list has been written.
export const saveAsXml = async (file, target, { signal, maxSize = MAX_SAVED_SIZE } = {}) => {
  const temp = `${target}.part`;
  const output = await fs.promises.open(temp, 'wx');

  let size = 0;
  let saved = false;
  try {
    try {
      for await (const chunk of readContent(file)) {
        if (signal?.aborted) {
          return null;
        }

        size += chunk.length;
        if (size > maxSize) {
          throw new Error('The filelist is too large');
        }

        await output.writeFile(chunk);
      }
    } finally {
      await output.close();
    }

    if (await exists(target)) {
      throw new Error(`File ${target} exists already`);
    }

    await fs.promises.rename(temp, target);
    saved = true;
    return size;
  } finally {
    if (!saved) {
      await fs.promises.rm(temp, { force: true });
    }
  }
};
