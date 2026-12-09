const retiredXcuitestSettings = new Set([
  'nativeWebTapTabBarVisibility',
  'nativeWebTapSmartAppBannerVisibility',
  'safariTabBarPosition',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// These settings were accepted as no-ops by XCUITest 12.
export function supportedXcuitestSettings(settings: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(settings).filter(([key]) => !retiredXcuitestSettings.has(key)));
}

function filterInitialSettings(caps: Record<string, unknown>, grouped: boolean) {
  const filtered = {...caps};
  for (const [key, value] of Object.entries(caps)) {
    if (!grouped && !key.startsWith('appium:')) {
      continue;
    }
    const name = key.replace(/^appium:/, '');
    if (name === 'settings' && isRecord(value)) {
      filtered[key] = supportedXcuitestSettings(value);
    } else if (
      name.startsWith('settings[') &&
      name.endsWith(']') &&
      retiredXcuitestSettings.has(name.slice('settings['.length, -1))
    ) {
      delete filtered[key];
    }
  }
  return filtered;
}

export function normalizeEmbeddedDriverOptions(caps: Record<string, unknown>, platform: 'android' | 'ios') {
  const normalized: Record<string, unknown> = platform === 'ios' ? filterInitialSettings(caps, false) : {...caps};
  if (platform === 'ios' && isRecord(caps['appium:options'])) {
    normalized['appium:options'] = filterInitialSettings(caps['appium:options'], true);
  }
  if (isRecord(caps.timeouts)) {
    const timeouts = {...caps.timeouts};
    for (const name of ['implicit', 'pageLoad', 'script']) {
      const value = timeouts[name];
      if (typeof value === 'string' && /^\d+$/.test(value) && Number.isSafeInteger(Number(value))) {
        timeouts[name] = Number(value);
      }
    }
    normalized.timeouts = timeouts;
  }
  return normalized;
}
