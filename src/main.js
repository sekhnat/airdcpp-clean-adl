import fs from 'node:fs/promises';
import path from 'node:path';

import { addContextMenuItems } from 'airdcpp-apisocket';
import SettingsManager from 'airdcpp-extension-settings';

import { createMatcher, parseIgnoredPaths } from './matcher.js';
import { formatReport, openReport } from './report.js';
import { parseRules } from './rules.js';
import { walkShare } from './share.js';

const CONFIG_VERSION = 1;
const SCAN_ACCESS = 'settings_edit';
const MENU_ICON = { semantic: 'yellow broom' };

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
    help: 'Full paths of files/directories to leave out from the results, one per line',
    type: 'text',
    optional: true,
    default_value: '',
  },
];

const HELP_TEXT = `

  Clean ADL commands

  /cleanadl scan [profile name] [--no-ignore] - Scan the whole share or a single share profile
  /cleanadl stop - Stop the running scan
`;

export default function main(socket, extension, { bundledRules }) {
  let settings;
  let session;
  // AbortController of the running scan
  let currentScan = null;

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

  const showReport = async (text) => {
    const name = `Clean ADL scan ${new Date().toLocaleString()}`;
    try {
      await openReport(socket, name, text, { server: extension.server, session });
    } catch (e) {
      const file = path.join(extension.logPath, `scan-${Date.now()}.txt`);
      await fs.writeFile(file, text);
      postEvent(`Failed to open the scan results (${e.message}), they were saved to ${file}`, 'warning');
    }
  };

  const runScan = async ({ roots, target, noIgnore }, signal) => {
    const start = Date.now();
    const { rules, rulesSource } = await loadRules();
    const matcher = createMatcher(
      rules,
      noIgnore ? undefined : parseIgnoredPaths(settings.getValue('ignored_paths')),
    );

    let itemCount = 0;
    const { skippedPaths } = await walkShare(
      socket,
      roots.map((root) => root.path),
      {
        signal,
        onItem: (item) => {
          itemCount++;
          matcher.add(item);
        },
      },
    );

    if (signal.aborted) {
      postEvent('Scan stopped', 'info');
      return;
    }

    const results = matcher.getResults();
    if (results.matched || skippedPaths.length) {
      const duration = Date.now() - start;
      await showReport(
        formatReport({
          date: new Date(start),
          target,
          rulesSource,
          ruleCount: rules.length,
          itemCount,
          results,
          skippedPaths,
          duration,
        }),
      );
    }

    let summary = `Scan of ${target} completed: ${results.matched} ${results.matched === 1 ? 'match' : 'matches'} in ${itemCount} entries`;
    if (results.ignored) {
      summary += `, ${results.ignored} ignored`;
    }
    if (skippedPaths.length) {
      summary += `, ${skippedPaths.length} not scanned`;
    }

    postEvent(summary, results.matched || skippedPaths.length ? 'warning' : 'info');
  };

  // Starts a scan in the background, returns an error message if that's not possible
  const startScan = (options) => {
    if (currentScan) {
      return 'A scan is running already';
    }

    if (!options.roots.length) {
      return `There are no shared directories in ${options.target}`;
    }

    const controller = new AbortController();
    currentScan = controller;
    postEvent(`Scanning ${options.target}...`, 'info');

    runScan(options, controller.signal)
      .catch((e) => postEvent(`Scan failed: ${e.message}`, 'error'))
      .finally(() => {
        currentScan = null;
      });

    return null;
  };

  const scanShare = async (options) =>
    startScan({ roots: await socket.get('share_roots'), target: 'the whole share', ...options });

  const scanProfile = async (name, options) => {
    const profiles = await socket.get('share_profiles');
    const profile = profiles.find((p) => p.name.toLowerCase() === name.toLowerCase());
    if (!profile) {
      return `Share profile "${name}" was not found, available profiles: ${profiles.map((p) => p.name).join(', ')}`;
    }

    const roots = (await socket.get('share_roots')).filter((root) => root.profiles.some(({ id }) => id === profile.id));
    return startScan({ roots, target: `share profile ${profile.name}`, ...options });
  };

  const scanRoots = async (ids) => {
    const roots = (await socket.get('share_roots')).filter((root) => ids.includes(root.id));
    return startScan({ roots, target: roots.map((root) => root.path).join(', ') });
  };

  // Errors have no other place to go when a scan is started from a menu
  const menuAction = (action) => async (data) => {
    const error = await action(data).catch((e) => e.message);
    if (error) {
      postEvent(error, 'error');
    }
  };

  const onScanCommand = async (args) => {
    const noIgnore = args.includes('--no-ignore');
    const profileName = args
      .filter((arg) => arg !== '--no-ignore')
      .join(' ')
      .replace(/^"(.*)"$/, '$1');

    const error = await (profileName ? scanProfile(profileName, { noIgnore }) : scanShare({ noIgnore })).catch(
      (e) => e.message,
    );

    return error
      ? { text: error, severity: 'error', type: 'system' }
      : { text: 'Scan started, see the event log for details', severity: 'info', type: 'system' };
  };

  // Returns the status message to show, null if the command isn't for us
  const handleCommand = async ({ command, args, permissions }) => {
    if (!permissions.includes('admin') && !permissions.includes(SCAN_ACCESS)) {
      return null;
    }

    if (command === 'help') {
      return { text: HELP_TEXT, severity: 'info', type: 'private' };
    }

    if (command !== 'cleanadl') {
      return null;
    }

    const [action, ...actionArgs] = args;
    switch (action) {
      case 'scan':
        return onScanCommand(actionArgs);
      case 'stop': {
        currentScan?.abort();
        return { text: currentScan ? 'Stopping the scan' : 'No scan is running', severity: 'info', type: 'system' };
      }
      default:
        return { text: HELP_TEXT, severity: 'info', type: 'private' };
    }
  };

  const onChatCommand = (apiModule) => async (data, entityId) => {
    const message = await handleCommand(data);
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

    const menu = { id: extension.name, name: 'Clean ADL' };
    await addContextMenuItems(
      socket,
      [
        {
          id: 'scan_share',
          title: 'Scan share with Clean ADL',
          icon: MENU_ICON,
          access: SCAN_ACCESS,
          filter: ({ selectedIds }) => selectedIds.includes(extension.name),
          onClick: menuAction(() => scanShare()),
        },
      ],
      'extension',
      menu,
    );
    await addContextMenuItems(
      socket,
      [
        {
          id: 'scan_roots',
          title: 'Scan with Clean ADL',
          icon: MENU_ICON,
          access: SCAN_ACCESS,
          onClick: menuAction(({ selectedIds }) => scanRoots(selectedIds)),
        },
      ],
      'share_root',
      menu,
    );
  };

  extension.onStop = () => {
    currentScan?.abort();
  };
}
