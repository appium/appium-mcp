const retiredXcuitestSettings = new Set([
  'nativeWebTapTabBarVisibility',
  'nativeWebTapSmartAppBannerVisibility',
  'safariTabBarPosition',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Embedded drivers skip the Appium server's promotion of grouped capabilities. */
export function expandAppiumOptions(caps: Record<string, unknown> = {}) {
  const {'appium:options': options, ...result} = caps;
  if (options === undefined) {
    return result;
  }
  if (!isRecord(options)) {
    throw new Error('appium:options must be an object for embedded sessions.');
  }
  for (const [key, value] of Object.entries(options)) {
    result[key.startsWith('appium:') ? key : `appium:${key}`] = value;
  }
  return result;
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

function isSupplied(value: unknown, allowEmpty = false) {
  return value !== undefined && (allowEmpty || value !== '');
}

function driverSettingDefaults(caps: Record<string, unknown>, platform: 'android' | 'ios') {
  // The driver already forwards the explicit cap to WDA. Do not overwrite it
  // with our post-session default. Explicit settings still take precedence.
  const defaults: Record<string, unknown> = {...defaultDriverSettings[platform]};
  const options = caps['appium:options'];
  if (
    platform === 'ios' &&
    [caps, ...(isRecord(options) ? [options] : [])].some(
      (source) => isSupplied(source['appium:maxTypingFrequency']) || isSupplied(source.maxTypingFrequency),
    )
  ) {
    delete defaults.maxTypingFrequency;
  }
  return defaults;
}

// Empty strings can clear a list such as pageSourceExcludedAttributes.
// Keep driver-specific settings intact, but let numeric defaults handle blanks.
export function acceptsEmptySetting(key: string, platform: 'android' | 'ios') {
  const match = /^(?:appium:)?settings\[(\S+)\]$/.exec(key);
  const defaults: Record<string, unknown> = defaultDriverSettings[platform];
  return !!match && typeof defaults[match[1]] !== 'number';
}

// Appium 3 extracts initial settings before promoting appium:options.
// Promote only settings here, with the same nested-over-top-level precedence.
export function prepareRemoteDriverOptions<T extends Record<string, unknown>>(caps: T, platform: 'android' | 'ios') {
  const promoted: Record<string, unknown> = {};
  const options = caps['appium:options'];
  if (isRecord(options)) {
    const remaining = {...options};
    for (const [key, value] of Object.entries(options)) {
      const name = key.replace(/^appium:/, '');
      if (/^settings(?:\[\S+\])?$/.test(name)) {
        delete remaining[key];
        if (isSupplied(value, acceptsEmptySetting(name, platform))) {
          promoted[`appium:${name}`] = value;
        }
      } else if (name === 'maxTypingFrequency' && !isSupplied(value)) {
        delete remaining[key];
      }
    }
    promoted['appium:options'] = remaining;
  }

  const result = {...caps, ...promoted};
  const defaults: Record<string, unknown> = {};
  // Individual settings override the settings map on the server.
  for (const [key, value] of Object.entries(driverSettingDefaults(result, platform))) {
    const allowEmpty = typeof value !== 'number';
    const supplied = ['settings', 'appium:settings'].some((prefix) => {
      const map = result[prefix];
      return (isRecord(map) && isSupplied(map[key], allowEmpty)) || isSupplied(result[`${prefix}[${key}]`], allowEmpty);
    });
    if (!supplied) {
      defaults[`appium:settings[${key}]`] = value;
    }
  }
  return {...result, ...defaults};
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
