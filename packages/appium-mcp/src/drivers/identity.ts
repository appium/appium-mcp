import type {ChromiumDriver} from 'appium-chromium-driver';
import type {AndroidUiautomator2Driver} from 'appium-uiautomator2-driver';
import type {XCUITestDriver} from 'appium-xcuitest-driver';
import type {Client} from 'webdriver';

import type {DriverInstance, DriverKind, NullableDriverInstance} from './types.js';

const kinds = new WeakMap<DriverInstance, DriverKind>();
const platforms = new WeakMap<DriverInstance, string | null>();

export function registerPlatform(driver: DriverInstance, platform: string | null) {
  platforms.set(driver, platform);
}

export function identifyDriver<T extends DriverInstance>(driver: T, kind: DriverKind): T {
  kinds.set(driver, kind);
  return driver;
}

function driverKind(driver: NullableDriverInstance): DriverKind | undefined {
  if (!driver) {
    return;
  }
  const known = kinds.get(driver);
  if (known) {
    return known;
  }
  // Raw drivers supplied outside the factory retain the legacy detection path.
  switch (driver.constructor?.name) {
    case 'AndroidUiautomator2Driver':
      return 'uiautomator2';
    case 'XCUITestDriver':
      return 'xcuitest';
    default:
      return 'remote';
  }
}

export function isChromiumSession(driver: NullableDriverInstance): driver is ChromiumDriver {
  return driverKind(driver) === 'chromium';
}

export function isRemoteDriverSession(driver: NullableDriverInstance): driver is Client {
  return driverKind(driver) === 'remote';
}

export function isAndroidUiautomator2DriverSession(
  driver: NullableDriverInstance,
): driver is AndroidUiautomator2Driver {
  return driverKind(driver) === 'uiautomator2';
}

export function isXCUITestDriverSession(driver: NullableDriverInstance): driver is XCUITestDriver {
  return driverKind(driver) === 'xcuitest';
}

export const PLATFORM = {
  android: 'Android',
  ios: 'iOS',
};

export const getPlatformName = (driver: any): string => {
  if (isAndroidUiautomator2DriverSession(driver)) {
    return PLATFORM.android;
  }
  if (isXCUITestDriverSession(driver)) {
    return PLATFORM.ios;
  }

  const client = driver as Client;
  if (client.isAndroid) {
    return PLATFORM.android;
  }
  if (client.isIOS) {
    return PLATFORM.ios;
  }

  // Attached clients may lack platform flags. Normalize only the two mobile
  // names used for command routing and preserve other drivers' platform names.
  const platform = platforms.get(client);
  if (platform) {
    if (/^android$/i.test(platform)) {
      return PLATFORM.android;
    }
    if (/^ios$/i.test(platform)) {
      return PLATFORM.ios;
    }
    return platform;
  }

  throw new Error('Unknown driver type');
};
