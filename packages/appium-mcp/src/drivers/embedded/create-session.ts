import type {AndroidUiautomator2Driver} from 'appium-uiautomator2-driver';
import type {XCUITestDriver} from 'appium-xcuitest-driver';

import {log} from '../../logger.js';
import type {Capabilities} from '../../session/types.js';
import {prepareEmbeddedDriverOptions} from '../../utils/embedded-driver-options.js';
import {releaseReservedPorts} from '../../utils/ports.js';
import {validateEmbeddedAppCapabilities} from '../../utils/remote-app-policy.js';
import {toolErrorMessage} from '../../utils/sensitive.js';
import {adapterFor} from '../adapter.js';
import {identifyDriver} from '../identity.js';
import {assignEmbeddedDriverPorts} from './ports.js';

export async function createEmbeddedSession(platform: 'android' | 'ios', finalCapabilities: Capabilities) {
  validateEmbeddedAppCapabilities(finalCapabilities);
  const {capabilities, initialSettings} = prepareEmbeddedDriverOptions(finalCapabilities, platform);
  const driver = await createDriverForPlatform(platform);
  const allocation = await assignEmbeddedDriverPorts(platform, capabilities as Capabilities);
  finalCapabilities = allocation.capabilities;
  log.info(`Sending session with ${driver.constructor.name}`);
  try {
    const sessionId = await createDriverSession(driver, finalCapabilities, initialSettings);
    return {driver, sessionId, capabilities: {...finalCapabilities, 'appium:settings': initialSettings}};
  } finally {
    // Release the reservations now that creation has settled: on success
    // Appium has bound the ports (the OS prevents reuse); on failure they're
    // free again. Either way the creation window they guarded is over.
    releaseReservedPorts(allocation.allocatedPorts);
  }
}

/**
 * Create the appropriate driver instance for the given platform
 */
async function createDriverForPlatform(
  platform: 'android' | 'ios',
): Promise<AndroidUiautomator2Driver | XCUITestDriver> {
  if (platform === 'android') {
    const {AndroidUiautomator2Driver} = await import('appium-uiautomator2-driver');
    const driver = new AndroidUiautomator2Driver({} as any);
    driver.relaxedSecurityEnabled = true;
    return identifyDriver(driver, 'uiautomator2');
  }
  if (platform === 'ios') {
    const {XCUITestDriver} = await import('appium-xcuitest-driver');
    const driver = new XCUITestDriver({} as any);
    driver.relaxedSecurityEnabled = true;
    return identifyDriver(driver, 'xcuitest');
  }
  throw new Error(`Unsupported platform: ${String(platform)}. Please choose 'android' or 'ios'.`);
}

/**
 * Create a new session with the given driver and capabilities
 */
async function createDriverSession(
  driver: AndroidUiautomator2Driver | XCUITestDriver,
  capabilities: Capabilities,
  initialSettings: Record<string, unknown>,
): Promise<string> {
  const result = await driver.createSession({
    alwaysMatch: capabilities,
    firstMatch: [{}],
  });
  // Appium drivers return [sessionId, caps], extract just the session ID
  const sessionId = Array.isArray(result) ? result[0] : result;
  try {
    await adapterFor(driver).updateSessionDriverSettings(initialSettings);
  } catch (error) {
    try {
      await driver.deleteSession(sessionId);
    } catch (cleanupError) {
      log.warn(
        `Failed to delete embedded session after settings initialization failed: ${toolErrorMessage(cleanupError)}`,
      );
    }
    throw error;
  }
  return sessionId;
}
