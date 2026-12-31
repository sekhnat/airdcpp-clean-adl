import fs from 'node:fs/promises';
import path from 'node:path';

import { addContextMenuItems } from 'airdcpp-apisocket';
import SettingsManager from 'airdcpp-extension-settings';

import { downloadFilelist, findUser, getSavedListName } from './download.js';
import { isFilelistName, sanitizeName, saveAsXml, walkFilelist } from './filelist.js';
import { createMatcher, parseIgnoredPaths } from './matcher.js';
import { formatReport, openReport, saveReport } from './report.js';
import { parseRules } from './rules.js';
import { walkShare } from './share.js';
import { withDeadline } from './time-limit.js';

const CONFIG_VERSION = 1;
const SCAN_ACCESS = 'settings_edit';
// By default, the application waits for menu items only for one second
const MENU_FILTER_TIMEOUT = 500;

const MENU_ICON = { semantic: 'yellow broom' };
const DOWNLOAD_ICON = { semantic: 'green download' };

const SETTING_DEFINITIONS = [
  {
    key: 'rules_file',
    title: 'Custom ADLSearch.xml',
    help: 'Leave empty to use the rules that are included in the extension. Only active regex rules are used.',
    type: 'existing_file_path',
    optional: true,
    default_value: '',
  },
  {
    key: 'ignored_paths',
    title: 'Ignored paths',
    help: 'Full paths of files/directories to leave out from the results of own share, one per line',
    type: 'text',
    optional: true,
    default_value: '',
  },
  {
    key: 'filelist_directory',
    title: 'Filelist folder',
    help: 'Folder for the filelists that are downloaded as .xml. Leave empty to use the default download directory.',
    type: 'directory_path',
    optional: true,
    default_value: '',
  },
];

const HELP_TEXT = `

  Clean ADL commands

  /cleanadl scan [profile name] [--no-ignore] - Scan the whole share or a single share profile
  /cleanadl user <nick> - Download the filelist of a user in this hub and scan it (the nick isn't needed in private chats)
  /cleanadl file <path> - Scan a filelist from disk (.xml or .xml.bz2)
  /cleanadl download <nick> - Download the filelist of a user in this hub as .xml (the nick isn't needed in private chats)
  /cleanadl stop - Stop the running scan or download
`;

const formatSize = (size) =>
  size < 1024 ** 2 ? `${(size / 1024).toFixed(1)} KiB` : `${(size / 1024 ** 2).toFixed(1)} MiB`;

export default function main(socket, extension, { bundledRules }) {
  let settings;
  let session;
  // AbortController of the running scan or download
  let currentTask = null;

  const postEvent = (text, severity) =>
    socket.post('events', { text, severity }).catch((e) => {
      socket.logger.error(`Failed to post event "${text}": ${e.message}`);
    });

  const loadRules = async () => {
    const file = settings.getValue('rules_file');
    if (!file) {
      return { rules: parseRules(bundledRules), rulesSource: 'included rules' };
    }

    try {
      return { rules: parseRules(await fs.readFile(file, 'utf8')), rulesSource: file };
    } catch (e) {
      throw new Error(`Failed to load the rules from ${file}: ${e.message}`);
    }
  };

  const saveFullReport = async (report) => {
    const file = path.join(extension.logPath, `scan-${Date.now()}.txt`);
    await saveReport(file, report);
    return file;
  };

  const showReport = async (report) => {
    let fullReport;
    try {
      let text = formatReport(report);
      if (!text) {
        fullReport = await saveFullReport(report);
        postEvent(`The scan results are too large for viewing, all of them were saved to ${fullReport}`, 'info');
        text = formatReport({ ...report, fullReport });
      }

      const name = `Clean ADL scan ${new Date().toLocaleString()}`;
      await openReport(socket, name, text, { server: extension.server, session });
    } catch (e) {
      fullReport ??= await saveFullReport(report);
      postEvent(`Failed to open the scan results (${e.message}), they were saved to ${fullReport}`, 'warning');
    }
  };

  // Scan sources:
  //   target: description of the content
  //   walk: function that calls onItems for the items and returns the skipped paths, like walkShare
  //   skippedReason: why paths may be skipped
  //   ignoredPaths: set of paths to ignore, optional
  const shareSource = (roots, target, { noIgnore } = {}) => {
    if (!roots.length) {
      throw new Error(`There are no shared directories in ${target}`);
    }

    return {
      target,
      skippedReason: 'no longer in share',
      ignoredPaths: noIgnore ? undefined : parseIgnoredPaths(settings.getValue('ignored_paths')),
      walk: (options) =>
        walkShare(
          socket,
          roots.map((root) => root.path),
          options,
        ),
    };
  };

  const filelistSource = (target, getFile, directories) => ({
    target: sanitizeName(target),
    skippedReason: 'content is not available in the filelist or the path is too long',
    walk: async ({ onItems, signal }) => {
      const file = await getFile(signal);
      return file ? walkFilelist(file, { onItems, signal, directories }) : { skippedPaths: [] };
    },
  });

  const formatOwner = ({ nicks, hub_names }) => `${nicks} (${hub_names})`;

  // The user must have been returned by findUser
  const userSource = (user, directories) => {
    const owner = formatOwner(user);
    return filelistSource(
      directories ? `${directories.join(', ')} from ${owner}` : `the share of ${owner}`,
      (signal) => downloadFilelist(socket, user, { signal }),
      directories,
    );
  };

  const runScan = async ({ target, walk, skippedReason, ignoredPaths }, signal) => {
    const start = Date.now();
    const { rules, rulesSource } = await loadRules();
    const matcher = createMatcher(rules, ignoredPaths);

    let itemCount = 0;
    const { skippedPaths } = await walk({
      signal,
      onItems: (items) => {
        itemCount += items.length;
        return matcher.add(items, signal);
      },
    });

    if (signal.aborted) {
      return;
    }

    const results = matcher.getResults();
    const hasFindings = results.matched || skippedPaths.length || results.slowRules.length;
    if (hasFindings) {
      const duration = Date.now() - start;
      await showReport({
        date: new Date(start),
        target,
        rulesSource,
        ruleCount: rules.length,
        itemCount,
        results,
        skippedPaths,
        skippedReason,
        duration,
      });
    }

    let summary = `Scan of ${target} completed: ${results.matched} ${results.matched === 1 ? 'match' : 'matches'} in ${itemCount} entries`;
    if (results.ignored) {
      summary += `, ${results.ignored} ignored`;
    }
    if (skippedPaths.length) {
      summary += `, ${skippedPaths.length} not scanned`;
    }
    if (results.slowRules.length) {
      summary += `, ${results.slowRules.length} ${results.slowRules.length === 1 ? 'rule was' : 'rules were'} too slow for some of them`;
    }

    postEvent(summary, hasFindings ? 'warning' : 'info');
  };

  const scanTask = (source) => ({
    description: `Scan of ${source.target}`,
    run: async (signal) => {
      postEvent(`Scanning ${source.target}...`, 'info');
      await runScan(source, signal);
    },
  });

  const getFilelistDirectory = async () => {
    const directory = settings.getValue('filelist_directory');
    if (directory) {
      return directory;
    }

    const { download_directory } = await socket.post('settings/get', { keys: ['download_directory'] });
    return download_directory;
  };

  const downloadTask = (user) => {
    const owner = sanitizeName(formatOwner(user));
    return {
      description: `Download of the filelist of ${owner}`,
      run: async (signal) => {
        postEvent(`Downloading the filelist of ${owner}...`, 'info');

        // Check the directory first to avoid useless downloads
        const directory = await getFilelistDirectory();
        await fs.mkdir(directory, { recursive: true });

        const file = await downloadFilelist(socket, user, { signal });
        if (!file) {
          return;
        }

        const target = path.join(directory, getSavedListName(file, user.cid, new Date()));
        const size = await saveAsXml(file, target, { signal });
        if (size !== null) {
          postEvent(`The filelist of ${owner} was saved to ${target} (${formatSize(size)})`, 'info');
        }
      },
    };
  };

  const runTasks = async (tasks, signal) => {
    for (const { description, run } of tasks) {
      if (signal.aborted) {
        break;
      }

      try {
        await run(signal);
      } catch (e) {
        postEvent(`${description} failed: ${e.message}`, 'error');
      }
    }

    if (signal.aborted) {
      postEvent('Clean ADL was stopped', 'info');
    }
  };

  // Starts running the tasks one by one in the background, throws if that's not possible
  const startTasks = (tasks) => {
    if (currentTask) {
      throw new Error('Another scan or download is running already');
    }

    const controller = new AbortController();
    currentTask = controller;
    runTasks(tasks, controller.signal).finally(() => {
      currentTask = null;
    });
  };

  const startScan = (source) => startTasks([scanTask(source)]);

  const scanShare = async (options) =>
    startScan(shareSource(await socket.get('share_roots'), 'the whole share', options));

  const scanProfile = async (name, options) => {
    const profiles = await socket.get('share_profiles');
    const profile = profiles.find((p) => p.name.toLowerCase() === name.toLowerCase());
    if (!profile) {
      throw new Error(
        `Share profile "${name}" was not found, available profiles: ${profiles.map((p) => p.name).join(', ')}`,
      );
    }

    const roots = (await socket.get('share_roots')).filter((root) => root.profiles.some(({ id }) => id === profile.id));
    startScan(shareSource(roots, `share profile ${profile.name}`, options));
  };

  const scanRoots = async (ids) => {
    const roots = (await socket.get('share_roots')).filter((root) => ids.includes(root.id));
    startScan(shareSource(roots, roots.map((root) => root.path).join(', ')));
  };

  // Actions for other users
  const scanUser = (user) => scanTask(userSource(user));
  const downloadUser = (user) => downloadTask(user);

  // Users that aren't available don't prevent running the action for the others
  const startForUsers = async (createTask, users) => {
    const tasks = [];
    for (const user of users) {
      try {
        tasks.push(createTask(await findUser(socket, user)));
      } catch (e) {
        if (users.length === 1) {
          throw e;
        }
        postEvent(e.message, 'error');
      }
    }

    if (tasks.length) {
      startTasks(tasks);
    }
  };

  const getHubUsers = (ids, hubId) => Promise.all(ids.map((id) => socket.get(`hubs/${hubId}/users/${id}`)));

  const getFilelistUsers = async (ids) => {
    const filelists = await Promise.all(ids.map((id) => socket.get(`filelists/${id}`)));
    return filelists.map(({ user }) => user);
  };

  const getFilelistItems = (ids, filelistId) =>
    Promise.all(ids.map((id) => socket.get(`filelists/${filelistId}/items/${id}`)));

  const scanFilelistDirectories = async (ids, filelistId) => {
    const { user } = await socket.get(`filelists/${filelistId}`);
    const items = await getFilelistItems(ids, filelistId);
    const directories = items.filter(({ type }) => type.id === 'directory').map(({ path }) => path);
    if (!directories.length) {
      throw new Error('No directories were selected');
    }

    startScan(userSource(await findUser(socket, user), directories));
  };

  const findNick = async (nick, hubId) => {
    const { hub_url } = await socket.get(`hubs/${hubId}`);
    const users = await socket.post('users/search_nicks', { pattern: nick, max_results: 10, hub_urls: [hub_url] });
    const user =
      users.find((u) => u.nick === nick) ?? users.find((u) => u.nick.toLowerCase() === nick.toLowerCase());
    if (!user) {
      const suggestions = users.length ? `, similar nicks: ${users.map((u) => u.nick).join(', ')}` : '';
      throw new Error(`User ${nick} was not found from this hub${suggestions}`);
    }

    return user;
  };

  const scanFile = async (file) => {
    if (!path.isAbsolute(file) || !isFilelistName(file)) {
      throw new Error('Full path of an .xml or .xml.bz2 file is required');
    }

    await fs.access(file).catch(() => {
      throw new Error(`File ${file} can't be read`);
    });
    startScan(filelistSource(`filelist ${file}`, async () => file));
  };

  // Errors have no other place to go when an action is started from a menu
  const menuAction = (action) => async (data) => {
    try {
      await action(data);
    } catch (e) {
      postEvent(e.message, 'error');
    }
  };

  const helpMessage = { text: HELP_TEXT, severity: 'info', type: 'private' };

  const parseTextArg = (args) => args.join(' ').replace(/^"(.*)"$/, '$1');

  const startFromCommand = async (action) => {
    try {
      await action();
      return { text: 'Started, see the event log for details', severity: 'info', type: 'system' };
    } catch (e) {
      return { text: e.message, severity: 'error', type: 'system' };
    }
  };

  const onScanCommand = (args) => {
    const noIgnore = args.includes('--no-ignore');
    const profileName = parseTextArg(args.filter((arg) => arg !== '--no-ignore'));
    return startFromCommand(() => (profileName ? scanProfile(profileName, { noIgnore }) : scanShare({ noIgnore })));
  };

  const onUserCommand = (createTask, args, apiModule, entityId) => {
    const nick = parseTextArg(args);
    if (apiModule === 'private_chat') {
      return startFromCommand(async () => {
        if (nick) {
          throw new Error('Nicks can be used only in hubs');
        }
        const { user } = await socket.get(`private_chat/${entityId}`);
        return startForUsers(createTask, [user]);
      });
    }

    return nick
      ? startFromCommand(async () => startForUsers(createTask, [await findNick(nick, entityId)]))
      : helpMessage;
  };

  const onFileCommand = (args) => {
    const file = parseTextArg(args);
    return file ? startFromCommand(() => scanFile(file)) : helpMessage;
  };

  // Returns the status message to show, null if the command isn't for us
  const handleCommand = async ({ command, args, permissions }, apiModule, entityId) => {
    if (!permissions.includes('admin') && !permissions.includes(SCAN_ACCESS)) {
      return null;
    }

    if (command === 'help') {
      return helpMessage;
    }

    if (command !== 'cleanadl') {
      return null;
    }

    const [action, ...actionArgs] = args;
    switch (action) {
      case 'scan':
        return onScanCommand(actionArgs);
      case 'user':
        return onUserCommand(scanUser, actionArgs, apiModule, entityId);
      case 'download':
        return onUserCommand(downloadUser, actionArgs, apiModule, entityId);
      case 'file':
        return onFileCommand(actionArgs);
      case 'stop': {
        currentTask?.abort();
        return { text: currentTask ? 'Stopping' : 'Nothing is running', severity: 'info', type: 'system' };
      }
      default:
        return helpMessage;
    }
  };

  // All items of a menu type must be added at once
  const addMenuItems = (menuType, items) =>
    addContextMenuItems(
      socket,
      items.map(({ filter = () => true, ...item }) => ({
        icon: MENU_ICON,
        access: SCAN_ACCESS,
        ...item,
        // Show the item if checking takes too long, the action will report possible errors
        filter: (data) => withDeadline(Promise.resolve(data).then(filter), MENU_FILTER_TIMEOUT, true),
      })),
      menuType,
      { id: extension.name, name: 'Clean ADL' },
    );

  // Items for menus where other users can be selected
  const addUserMenuItems = (menuType, { scanTitle, getUsers, filter }) =>
    addMenuItems(menuType, [
      {
        id: 'scan_users',
        title: scanTitle,
        filter,
        onClick: menuAction(async (data) => startForUsers(scanUser, await getUsers(data))),
      },
      {
        id: 'download_filelists',
        title: 'Download filelist as .xml',
        icon: DOWNLOAD_ICON,
        filter,
        onClick: menuAction(async (data) => startForUsers(downloadUser, await getUsers(data))),
      },
    ]);

  const onChatCommand = (apiModule) => async (data, entityId) => {
    const message = await handleCommand(data, apiModule, entityId);
    if (message) {
      socket.post(`${apiModule}/${entityId}/status_message`, { ...message, owner: data.owner }).catch((e) => {
        socket.logger.error(`Failed to post status message: ${e.message}`);
      });
    }
  };

  extension.onStart = async (sessionInfo) => {
    session = sessionInfo;
    settings = SettingsManager(socket, {
      extensionName: extension.name,
      configFile: path.join(extension.configPath, 'config.json'),
      configVersion: CONFIG_VERSION,
      definitions: SETTING_DEFINITIONS,
    });
    await settings.load();

    await socket.addListener('hubs', 'hub_text_command', onChatCommand('hubs'));
    await socket.addListener('private_chat', 'private_chat_text_command', onChatCommand('private_chat'));

    const isRemoteFilelist = async (id) => !(await socket.get(`filelists/${id}`)).share_profile;

    await addMenuItems('extension', [
      {
        id: 'scan_share',
        title: 'Scan share with Clean ADL',
        filter: ({ selectedIds }) => selectedIds.includes(extension.name),
        onClick: menuAction(() => scanShare()),
      },
    ]);
    await addMenuItems('share_root', [
      {
        id: 'scan_roots',
        title: 'Scan with Clean ADL',
        onClick: menuAction(({ selectedIds }) => scanRoots(selectedIds)),
      },
    ]);
    await addUserMenuItems('hinted_user', {
      scanTitle: 'Scan share with Clean ADL',
      getUsers: ({ selectedIds }) => selectedIds,
      filter: ({ selectedIds }) => selectedIds.some(({ flags }) => !flags.includes('self')),
    });
    await addUserMenuItems('hub_user', {
      scanTitle: 'Scan share with Clean ADL',
      getUsers: ({ selectedIds, entityId }) => getHubUsers(selectedIds, entityId),
    });
    await addUserMenuItems('filelist', {
      scanTitle: 'Scan filelist with Clean ADL',
      getUsers: ({ selectedIds }) => getFilelistUsers(selectedIds),
      filter: async ({ selectedIds }) => (await Promise.all(selectedIds.map(isRemoteFilelist))).every(Boolean),
    });
    await addMenuItems('filelist_item', [
      {
        id: 'scan_filelist_directories',
        title: 'Scan with Clean ADL',
        filter: async ({ selectedIds, entityId }) =>
          (await isRemoteFilelist(entityId)) &&
          (await getFilelistItems(selectedIds, entityId)).some(({ type }) => type.id === 'directory'),
        onClick: menuAction(({ selectedIds, entityId }) => scanFilelistDirectories(selectedIds, entityId)),
      },
    ]);
  };

  extension.onStop = () => {
    currentTask?.abort();
  };
}
