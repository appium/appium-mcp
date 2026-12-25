import type {InstalledApp} from './types.js';

export function androidApps(result: Record<string, unknown> | string[]): InstalledApp[] {
  const ids = Array.isArray(result) ? result : Object.keys(result);
  return ids.map((packageName) => ({packageName, appName: packageName}));
}

export function iosApps(
  result: Record<string, Record<string, unknown> | undefined>,
): {packageName: string; appName: string}[] {
  return Object.entries(result).map(([id, attrs]) => ({
    packageName: id,
    appName: (attrs?.CFBundleDisplayName || attrs?.CFBundleName || (attrs as any)?.name || '') as string,
  }));
}

export function iosSimulatorApps(
  apps: Record<string, Record<string, unknown>>,
  type?: 'User' | 'System',
): InstalledApp[] {
  return iosApps(
    type ? Object.fromEntries(Object.entries(apps).filter(([, attrs]) => attrs.ApplicationType === type)) : apps,
  );
}
