import { kvs } from '@forge/kvs';
import { normalizeSettings } from '../domain/settings';
import type { AppSettings } from '../domain/settings';

const SETTINGS_KEY = 'settings';

/**
 * Settings are read from storage on every invocation. They are never cached in
 * module scope: a warm runtime can serve another installation next.
 */
export const loadSettings = async (): Promise<AppSettings> => normalizeSettings(await kvs.get<unknown>(SETTINGS_KEY));

export const saveSettings = async (settings: AppSettings): Promise<AppSettings> => {
  const normalized = normalizeSettings(settings);
  await kvs.set(SETTINGS_KEY, normalized);
  return normalized;
};
