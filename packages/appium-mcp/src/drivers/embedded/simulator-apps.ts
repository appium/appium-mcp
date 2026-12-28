import type {XCUITestDriver} from 'appium-xcuitest-driver';
import {exec} from 'teen_process';

import {iosSimulatorApps} from '../apps.js';

export async function simulatorApps(driver: XCUITestDriver, type?: 'User' | 'System') {
  if (!driver.caps?.udid) {
    throw new Error('Could not determine simulator UDID from session capabilities');
  }
  const {stdout: plist} = await driver.mobileSimctl('listapps', [], 5000);
  const {stdout} = await exec('plutil', ['-convert', 'json', '-o', '-', '-'], {input: plist, timeout: 5000});
  const apps: Record<string, Record<string, unknown>> = JSON.parse(stdout) || {};
  return iosSimulatorApps(apps, type);
}
