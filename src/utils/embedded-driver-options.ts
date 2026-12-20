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

export const defaultDriverSettings = {
  android: {actionAcknowledgmentTimeout: 0, waitForIdleTimeout: 0, waitForSelectorTimeout: 0},
  ios: {
    animationCoolOffTimeout: 0.5,
    maxTypingFrequency: 30,
    pageSourceExcludedAttributes: 'visible,accessible,customActions',
  },
};

function driverSettingDefaults(caps: Record<string, unknown>, platform: 'android' | 'ios') {
  // The driver already forwards the explicit cap to WDA. Do not overwrite it
  // with our post-session default. Explicit settings still take precedence.
  const defaults: Record<string, unknown> = {...defaultDriverSettings[platform]};
  const options = caps['appium:options'];
  if (
    platform === 'ios' &&
    [caps, ...(isRecord(options) ? [options] : [])].some(
      (source) => source['appium:maxTypingFrequency'] !== undefined || source.maxTypingFrequency !== undefined,
    )
  ) {
    delete defaults.maxTypingFrequency;
  }
  return defaults;
}

// Appium applies individual settings after the settings map. Injecting a
// bracketed default for an existing setting would override the caller's map.
export function remoteSettingsCaps(platform: 'android' | 'ios', caps: Record<string, unknown>) {
  const defaults = driverSettingDefaults(caps, platform);
  const options = caps['appium:options'];
  for (const source of [caps, ...(isRecord(options) ? [options] : [])]) {
    for (const key of Object.keys(defaults)) {
      for (const prefix of ['settings', 'appium:settings']) {
        const map = source[prefix];
        if ((isRecord(map) && Object.hasOwn(map, key)) || Object.hasOwn(source, `${prefix}[${key}]`)) {
          delete defaults[key];
        }
      }
    }
  }
  return Object.fromEntries(Object.entries(defaults).map(([key, value]) => [`appium:settings[${key}]`, value]));
}

// Appium's server normally extracts and applies settings. Embedded sessions call the inner driver directly.
export function prepareEmbeddedDriverOptions(caps: Record<string, unknown>, platform: 'android' | 'ios') {
  let settings: Record<string, unknown> = {};
  const individual = new Map<string, unknown>();
  function extract(source: Record<string, unknown>) {
    const rest = {...source};
    for (const [key, value] of Object.entries(source)) {
      const name = key.replace(/^appium:/, '');
      if (name === 'settings') {
        if (!isRecord(value)) {
          throw new Error(`Expected an object for the ${key} capability.`);
        }
        settings = value;
        delete rest[key];
      } else {
        const match = /^settings\[(\S+)\]$/.exec(name);
        if (match) {
          individual.set(match[1], value);
          delete rest[key];
        }
      }
    }
    return rest;
  }
  const capabilities = extract(caps);
  if (isRecord(caps['appium:options'])) {
    capabilities['appium:options'] = extract(caps['appium:options']);
  }
  for (const key of ['timeouts', 'appium:timeouts']) {
    const value = caps[key];
    if (!isRecord(value)) {
      continue;
    }
    const timeouts = {...value};
    for (const name of ['implicit', 'pageLoad', 'script']) {
      const timeout = timeouts[name];
      if (typeof timeout === 'string' && /^\d+$/.test(timeout) && Number.isSafeInteger(Number(timeout))) {
        timeouts[name] = Number(timeout);
      }
    }
    capabilities[key] = timeouts;
  }
  const defaults = driverSettingDefaults(caps, platform);
  const initialSettings = {...defaults, ...settings, ...Object.fromEntries(individual)};
  return {
    capabilities,
    initialSettings: platform === 'ios' ? supportedXcuitestSettings(initialSettings) : initialSettings,
  };
}
