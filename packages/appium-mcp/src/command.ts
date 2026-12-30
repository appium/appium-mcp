import type {StringRecord} from '@appium/types';

import {adapterFor} from './drivers/adapter.js';
import type {DriverInstance} from './drivers/types.js';
import {resolveSecret} from './utils/secrets.js';

export async function setValue(driver: DriverInstance, elementUUID: string, text: string, w3cActions = false) {
  const value = resolveSecret(text);
  if (w3cActions) {
    if (value !== text) {
      // Appium logs one entry per key here, which masking cannot recognize.
      throw new Error('Secrets need elementUUID without w3cActions. Nothing was typed.');
    }
    return await adapterFor(driver).performActions([buildW3cKeyActions(value)]);
  }
  return adapterFor(driver).setValue(elementUUID, value, value !== text);
}

export function buildW3cKeyActions(text: string): StringRecord<any> {
  const actions = Array.from(text).flatMap((char) => [
    {type: 'keyDown', value: char},
    {type: 'keyUp', value: char},
  ]);

  return {
    type: 'key',
    id: 'keyboard',
    actions,
  };
}

export async function getWindowSize(driver: DriverInstance) {
  const {width, height} = await adapterFor(driver).getWindowRect();
  return {width, height};
}

export async function getClipboard(driver: DriverInstance): Promise<string> {
  const result = await adapterFor(driver).execute('mobile: getClipboard', {});
  if (!result) {
    return '';
  }
  return Buffer.from(String(result), 'base64').toString('utf-8');
}

/**
 * Set the clipboard content to the provided plain text.
 *
 * Uses the `mobile: setClipboard` execute command which works uniformly
 * across Android (UiAutomator2), iOS (XCUITest), and remote WebDriver
 * clients. The content is base64-encoded before sending.
 *
 * @param driver - The driver instance to use.
 * @param content - Plain text string to write to the clipboard.
 */
export async function setClipboard(driver: DriverInstance, content: string): Promise<void> {
  const base64Content = Buffer.from(content, 'utf-8').toString('base64');
  await adapterFor(driver).execute('mobile: setClipboard', {
    content: base64Content,
    contentType: 'plaintext',
  });
}
