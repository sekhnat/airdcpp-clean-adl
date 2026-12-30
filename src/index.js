// Entry point executed by the extension manager
import { ManagedExtension } from 'airdcpp-extension';

import bundledRules from '../rules/ADLSearch.xml';
import main from './main.js';

ManagedExtension((socket, extension) => main(socket, extension, { bundledRules }));
