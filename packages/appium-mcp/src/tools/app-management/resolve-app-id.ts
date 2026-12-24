import {listInstalledApps} from '../../drivers/adapter.js';
import type {DriverInstance, InstalledApp} from '../../drivers/types.js';
import {noActiveDriverSessionMessage, resolveDriver} from '../tool-response.js';

interface CacheEntry {
  apps: InstalledApp[];
  timestamp: number;
}

const CACHE_TTL_MS = 60_000; // 1 minute
const appListCache = new WeakMap<DriverInstance, CacheEntry>();

export function invalidateAppListCache(driver: DriverInstance): void {
  appListCache.delete(driver);
}

/**
 * Exact lookup accepts only a unique display name and requires a fresh, complete list.
 * Fuzzy matching priority (highest first):
 *   1. Exact display name match (case-insensitive)
 *   2. Display name starts with query
 *   3. Display name contains query
 *   4. Package name last segment contains query
 *   5. Full package name contains query
 *
 * Throws if no unique best match is found.
 */
export async function resolveAppId(
  name: string,
  target: DriverInstance | string,
  match: 'exact' | 'fuzzy' = 'fuzzy',
): Promise<string> {
  const query = name.toLowerCase().trim();
  if (!query) {
    throw new Error('App name must not be empty or whitespace.');
  }
  const apps = await getInstalledApps(target, match === 'exact');

  const ids =
    match === 'exact'
      ? new Set(apps.filter((app) => (app.appName ?? '').toLowerCase() === query).map((app) => app.packageName))
      : bestMatchingIds(apps, query);
  if (ids.size === 0) {
    if (match === 'exact') {
      throw new Error(
        `No exact display name match for "${name}". Use action=list and pass the package or bundle identifier as id.`,
      );
    }
    throw new Error(
      `No installed app matched the name "${name}". Use appium_app_lifecycle with action=list to see available apps.`,
    );
  }

  if (ids.size > 1) {
    throw new Error(
      `App name "${name}" is ambiguous. Use action=list and pass the exact package or bundle identifier as id.`,
    );
  }
  const [id] = ids;
  return id;
}

function bestMatchingIds(apps: InstalledApp[], query: string): Set<string> {
  const ids = new Set<string>();
  let best = 0;
  for (const app of apps) {
    const displayName = (app.appName ?? '').toLowerCase();
    const score = scoreAppMatch(displayName, app.packageName, query);
    if (!score || score < best) {
      continue;
    }
    if (score > best) {
      best = score;
      ids.clear();
    }
    ids.add(app.packageName);
  }
  return ids;
}

function scoreAppMatch(displayName: string, packageName: string, query: string): number {
  if (displayName === query) {
    return 5;
  }
  if (displayName.startsWith(query)) {
    return 4;
  }
  if (displayName.includes(query)) {
    return 3;
  }
  const pkg = packageName.toLowerCase();
  if (pkg.slice(pkg.lastIndexOf('.') + 1).includes(query)) {
    return 2;
  }
  return pkg.includes(query) ? 1 : 0;
}

async function getInstalledApps(
  target: DriverInstance | string,
  requireCompleteList: boolean,
): Promise<InstalledApp[]> {
  let driver: DriverInstance;
  if (typeof target === 'string') {
    const resolved = await resolveDriver(target);
    if (!resolved.ok) {
      throw new Error(noActiveDriverSessionMessage(target));
    }
    driver = resolved.driver;
  } else {
    driver = target;
  }
  const cached = appListCache.get(driver);
  if (!requireCompleteList && cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
    return cached.apps;
  }
  const apps = await listInstalledApps(driver, requireCompleteList);
  appListCache.set(driver, {apps, timestamp: Date.now()});
  return apps;
}
