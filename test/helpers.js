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
