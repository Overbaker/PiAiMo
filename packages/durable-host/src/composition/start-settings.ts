import type { EventEmitter } from 'node:events';
import { ExtensionSettingsFile } from './settings.js';
import type { ExtensionSettingsOptions } from './settings.js';

export interface StartExtensionSettingsOptions extends Omit<ExtensionSettingsOptions, 'path'> {
  path?: string;
  signals?: Pick<EventEmitter, 'on' | 'off'>;
  onReloadError(error: unknown): void;
}

export async function startExtensionSettings(options: StartExtensionSettingsOptions) {
  const settings = await ExtensionSettingsFile.open({ ...options,
    path: options.path ?? process.env.AIMO_EXTENSIONS_CONFIG ?? '/etc/aimo/extensions.json' });
  const close = settings.bindSighup(options.signals ?? process, options.onReloadError);
  return { settings, close };
}
