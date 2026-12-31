// Formatting and displaying of scan results
import fs from 'node:fs/promises';

// The maximum size of requests in the application is 32 MB, but texts are slow to view in browsers well before that
const MAX_VIEW_SIZE = 10 * 1000 ** 2;

// Number of paths to list in each category when the whole report is too large for viewing
const MAX_SHORT_PATHS = 1000;

const MAX_PATTERN_LENGTH = 100;

// The date also makes each report unique: the UI wouldn't open a new tab for a file that is open already
function* getReportLines({
  date,
  target,
  rulesSource,
  ruleCount,
  itemCount,
  results,
  skippedPaths,
  skippedReason,
  duration,
  fullReport,
}) {
  function* listPaths(paths) {
    const count = fullReport ? Math.min(paths.length, MAX_SHORT_PATHS) : paths.length;
    for (let i = 0; i < count; i++) {
      yield paths[i];
    }

    if (count < paths.length) {
      yield `... and ${paths.length - count} more`;
    }
  }

  yield `Clean ADL scan of ${target}`;
  yield '';
  if (fullReport) {
    yield `There were too many matches to show all of them, the full report is in ${fullReport}`;
    yield '';
  }

  yield `> Date:        ${date.toISOString()}`;
  yield `> Rules:       ${ruleCount} (${rulesSource})`;
  yield `> Scanned:     ${itemCount} entries`;
  yield `> Matched:     ${results.matched + results.ignored} entries`;
  yield `> Ignored:     ${results.ignored} entries`;
  yield `> Time spent:  ${(duration / 1000).toFixed(2)} seconds`;

  for (const { category, paths } of results.categories) {
    yield '';
    yield category;
    yield* listPaths(paths);
  }

  if (skippedPaths.length) {
    yield '';
    yield `Not scanned (${skippedReason}):`;
    yield* listPaths(skippedPaths);
  }

  for (const { category, pattern, paths, disabled } of results.slowRules) {
    const shortPattern = pattern.length > MAX_PATTERN_LENGTH ? `${pattern.slice(0, MAX_PATTERN_LENGTH)}...` : pattern;
    yield '';
    yield `Not checked with a rule of ${category} because it was too slow (${shortPattern}):`;
    yield* listPaths(paths);
    if (disabled) {
      yield "The rule wasn't used for the rest of the scan";
    }
  }
}

const joinLines = (lines) => `${lines.join('\n')}\n`;

// Returns null if the report is too large for viewing. It is shortened if the path of the full report is given.
export const formatReport = (report) => {
  const lines = [];
  let size = 0;
  for (const line of getReportLines(report)) {
    lines.push(line);
    size += Buffer.byteLength(line) + 1;
    if (size > MAX_VIEW_SIZE && !report.fullReport) {
      return null;
    }
  }

  return joinLines(lines);
};

// Writes the complete report in a file. It may be too long for a single string.
export const saveReport = async (file, report) => {
  const output = await fs.open(file, 'wx');
  try {
    let lines = [];
    for (const line of getReportLines(report)) {
      lines.push(line);
      if (lines.length === 10000) {
        await output.writeFile(joinLines(lines));
        lines = [];
      }
    }

    if (lines.length) {
      await output.writeFile(joinLines(lines));
    }
  } finally {
    await output.close();
  }
};

const uploadTempFile = async (text, { server, session }) => {
  const url = `${server.secure ? 'https' : 'http'}://${server.address}/temp`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `${session.token_type} ${session.auth_token}` },
    body: text,
  });

  const fileId = response.headers.get('location');
  if (!response.ok || !fileId) {
    throw new Error(`Upload failed: ${response.status} ${response.statusText}`);
  }

  return fileId;
};

// Opens the text in a new tab in the UI
export const openReport = async (socket, name, text, { server, session }) => {
  const fileId = await uploadTempFile(text, { server, session });

  // Files can be viewed by TTH after they have been shared. Only our own user may access this one.
  const { item, magnet } = await socket.post('share/temp_shares', {
    file_id: fileId,
    name,
    cid: session.system_info.cid,
  });

  try {
    const tth = item?.tth ?? /xt=urn:tree:tiger:([A-Z2-7]+)/.exec(magnet)[1];
    await socket.post(`view_files/${tth}`, { text: true });
  } finally {
    if (item) {
      await socket.delete(`share/temp_shares/${item.id}`);
    }
  }
};
