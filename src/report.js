// Formatting and displaying of scan results

// The date also makes each report unique: the UI wouldn't open a new tab for a file that is open already
export const formatReport = ({
  date,
  target,
  rulesSource,
  ruleCount,
  itemCount,
  results,
  skippedPaths,
  skippedReason,
  duration,
}) => {
  const lines = [
    `Clean ADL scan of ${target}`,
    '',
    `> Date:        ${date.toISOString()}`,
    `> Rules:       ${ruleCount} (${rulesSource})`,
    `> Scanned:     ${itemCount} entries`,
    `> Matched:     ${results.matched + results.ignored} entries`,
    `> Ignored:     ${results.ignored} entries`,
    `> Time spent:  ${(duration / 1000).toFixed(2)} seconds`,
  ];

  for (const { category, paths } of results.categories) {
    lines.push('', category, ...paths);
  }

  if (skippedPaths.length) {
    lines.push('', `Not scanned (${skippedReason}):`, ...skippedPaths);
  }

  return lines.join('\n') + '\n';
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
