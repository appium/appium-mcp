import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import type {XCUITestDriver} from 'appium-xcuitest-driver';
import {exec} from 'teen_process';

import {iosApps} from '../apps.js';

export async function simulatorApps(driver: XCUITestDriver, type?: 'User' | 'System') {
  if (!driver.caps?.udid) {
    throw new Error('Could not determine simulator UDID from session capabilities');
  }
  const {stdout} = await driver.mobileSimctl('listapps', [], 5000);
  const apps: Record<string, Record<string, unknown>> = JSON.parse(await convertPlistToJson(stdout)) || {};
  return iosApps(
    type ? Object.fromEntries(Object.entries(apps).filter(([, attrs]) => attrs.ApplicationType === type)) : apps,
  );
}

async function convertPlistToJson(plist: string, timeout = 5000): Promise<string> {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'appium-mcp-listapps-'));
  const plistPath = join(temporaryDirectory, 'listapps.plist');

  try {
    await writeFile(plistPath, plist, 'utf8');
    const {stdout} = await exec('plutil', ['-convert', 'json', '-o', '-', '--', plistPath], {timeout});
    return stdout;
  } finally {
    await rm(temporaryDirectory, {recursive: true, force: true});
  }
}
