import fs from 'node:fs';

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), 'utf8');

export const rulesXml = read('../rules/ADLSearch.xml');
export const shareFixture = JSON.parse(read('fixtures/share.json'));
export const expectedMatches = JSON.parse(read('fixtures/expected.json'));

const apiError = (code, message) => Object.assign(new Error(message), { code });

// Implements the parts of the share API that are used for listing content, using real API semantics
export const createShareApi = (roots) => {
  const directories = new Map();

  const addDirectory = (path) => {
    if (!directories.has(path)) {
      directories.set(path, new Map());
    }
    return directories.get(path);
  };

  for (const { name, files } of roots) {
    const rootPath = `/${name}/`;
    addDirectory(rootPath);
    for (const [file, size] of Object.entries(files)) {
      const parts = file.split('/');
      const fileName = parts.pop();
      let parent = rootPath;
      for (const part of parts) {
        const path = `${parent}${part}/`;
        addDirectory(parent).set(part, { name: part, path, size: 0, type: { id: 'directory' } });
        addDirectory(path);
        parent = path;
      }
      addDirectory(parent).set(fileName, {
        name: fileName,
        path: parent + fileName,
        size,
        type: { id: 'file' },
      });
    }
  }

  const getContent = (url, { path }) => {
    const [, start, count] = /content\/(\d+)\/(\d+)$/.exec(url).map(Number);
    if (!directories.has(path)) {
      throw apiError(422, 'Path was not found');
    }

    const items = [...directories.get(path).values()];
    if (items.length && start >= items.length) {
      throw new Error('This would crash the application');
    }

    return items.slice(start, start + count);
  };

  return { directories, rootPaths: roots.map(({ name }) => `/${name}/`), getContent };
};

const escapeXml = (text) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

// Creates a filelist from the same content that is accepted by createShareApi
export const createFilelistXml = (roots) => {
  const createTree = (files) => {
    const tree = new Map();
    for (const [file, size] of Object.entries(files)) {
      const parts = file.split('/');
      const fileName = parts.pop();
      let parent = tree;
      for (const part of parts) {
        if (!parent.has(part)) {
          parent.set(part, new Map());
        }
        parent = parent.get(part);
      }
      parent.set(fileName, size);
    }
    return tree;
  };

  const format = (tree) =>
    [...tree]
      .map(([name, content]) =>
        content instanceof Map
          ? `<Directory Name="${escapeXml(name)}" Date="1">\r\n${format(content)}</Directory>\r\n`
          : `<File Name="${escapeXml(name)}" Size="${content}" TTH="LWPNACQDBZRYXW3VHJVCJ64QBZNGHOHHHZWCLNQ"/>\r\n`,
      )
      .join('');

  const content = format(new Map(roots.map(({ name, files }) => [name, createTree(files)])));
  return `<?xml version="1.0" encoding="utf-8" standalone="yes"?>\r\n<FileListing Version="1" CID="X" Base="/" Generator="Test">\r\n${content}</FileListing>\r\n`;
};
