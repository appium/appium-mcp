import type {XCUITestDriver} from 'appium-xcuitest-driver';

import {type DriverInstance, getPlatformName, PLATFORM, isXCUITestDriverSession} from '../../session-store.js';
import {noActiveDriverSessionMessage, resolveDriver} from '../tool-response.js';
import {listAppsFromDevice} from './list-apps.js';

interface CacheEntry {
  apps: {packageName: string; appName: string}[];
  timestamp: number;
}

const CACHE_TTL_MS = 60_000; // 1 minute
const appListCache = new WeakMap<DriverInstance, CacheEntry>();

export function invalidateAppListCache(driver: DriverInstance): void {
  appListCache.delete(driver);
}

/**
 * Resolve a human-readable app name to an installed package/bundle ID using
 * fuzzy string matching. Matching priority (highest first):
 *   1. Exact display name match (case-insensitive)
 *   2. Display name starts with query
 *   3. Display name contains query
 *   4. Package name last segment contains query
 *   5. Full package name contains query
 *
 * Throws if no unique best match is found.
 */
export async function resolveId(
  id: string | undefined,
  name: string | undefined,
  target: DriverInstance | string,
): Promise<string> {
  if (id !== undefined) {
    if (!id.trim()) {
      throw new Error('App id must not be empty or whitespace.');
    }
    return id;
  }
  if (name) {
    return resolveAppId(name, target);
  }
  throw new Error('Either id or name must be provided');
}

export async function resolveAppId(name: string, target: DriverInstance | string): Promise<string> {
  const query = name.toLowerCase().trim();
  if (!query) {
    throw new Error('App name must not be empty or whitespace.');
  }
  const apps = await getInstalledApps(target);

  type ScoredApp = {packageName: string; score: number};
  const scored: ScoredApp[] = [];

  for (const app of apps) {
    const displayName = (app.appName ?? '').toLowerCase();
    const pkg = app.packageName.toLowerCase();
    const pkgLastSegment = pkg.split('.').at(-1) ?? pkg;

    if (displayName === query) {
      scored.push({packageName: app.packageName, score: 100});
    } else if (displayName.startsWith(query)) {
      scored.push({packageName: app.packageName, score: 80});
    } else if (displayName.includes(query)) {
      scored.push({packageName: app.packageName, score: 60});
    } else if (pkgLastSegment.includes(query)) {
      scored.push({packageName: app.packageName, score: 40});
    } else if (pkg.includes(query)) {
      scored.push({packageName: app.packageName, score: 20});
    }
  }

  if (scored.length === 0) {
    throw new Error(
      `No installed app matched the name "${name}". Use appium_app_lifecycle with action=list to see available apps.`,
    );
  }

  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];
  if (scored.some((app) => app.score === best.score && app.packageName !== best.packageName)) {
    throw new Error(
      `App name "${name}" is ambiguous. Use action=list and pass the exact package or bundle identifier as id.`,
    );
  }
  return best.packageName;
}

async function getInstalledApps(target: DriverInstance | string): Promise<{packageName: string; appName: string}[]> {
  let driver: DriverInstance;
  if (typeof target === 'string') {
    const resolved = await resolveDriver(target);
    if (!resolved.ok) throw new Error(noActiveDriverSessionMessage(target));
    driver = resolved.driver;
  } else {
    driver = target;
  }
  const cached = appListCache.get(driver);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) return cached.apps;
  const platform = getPlatformName(driver);

  let apps: {packageName: string; appName: string}[];
  const isSimulator = isXCUITestDriverSession(driver) ? (driver as XCUITestDriver).isSimulator() : false;

  if (platform === PLATFORM.ios && !isSimulator) {
    // Real iOS device: User and System app lists are separate — fetch both in parallel.
    // Use allSettled so a failure on one type (e.g. System) doesn't discard the other.
    const results = await Promise.allSettled([
      listAppsFromDevice(driver, 'User'),
      listAppsFromDevice(driver, 'System'),
    ]);
    const failures = results.filter((result) => result.status === 'rejected');
    if (failures.length === results.length) {
      throw failures[0].reason;
    }
    const seen = new Set<string>();
    apps = [];
    for (const result of results) {
      if (result.status === 'fulfilled') {
        for (const app of result.value) {
          if (!seen.has(app.packageName)) {
            seen.add(app.packageName);
            apps.push(app);
          }
        }
      }
    }
  } else {
    // Android or iOS Simulator: single call returns all apps
    apps = await listAppsFromDevice(driver, 'User');
  }

  appListCache.set(driver, {apps, timestamp: Date.now()});
  return apps;
}
