import type {ActionSequence, Element as AppiumElement, Rect, StringRecord} from '@appium/types';

import {adapterFor} from './drivers/adapter.js';
import type {DriverInstance, IOSRecordingOptions, AndroidRecordingOptions} from './drivers/types.js';
import {getPlatformName, PLATFORM, isXCUITestDriverSession} from './session-store.js';
export async function execute(driver: DriverInstance, cmd: string, params: any): Promise<any> {
  return adapterFor(driver).execute(cmd, params);
}
export async function queryAppState(driver: DriverInstance, appId: string): Promise<number> {
  return adapterFor(driver).queryAppState(appId);
}
export async function getSessionDriverSettings(driver: DriverInstance): Promise<StringRecord<unknown>> {
  return adapterFor(driver).getSessionDriverSettings();
}
export async function updateSessionDriverSettings(
  driver: DriverInstance,
  settings: StringRecord<unknown>,
): Promise<void> {
  return adapterFor(driver).updateSessionDriverSettings(settings);
}
export async function activateApp(driver: DriverInstance, appId: string): Promise<void> {
  return adapterFor(driver).activateApp(appId);
}
export async function getCurrentContext(driver: DriverInstance): Promise<string> {
  return adapterFor(driver).getCurrentContext();
}
export async function getContexts(driver: DriverInstance): Promise<string[]> {
  return adapterFor(driver).getContexts();
}
export async function setContext(driver: DriverInstance, name?: string): Promise<void> {
  return adapterFor(driver).setContext(name);
}
export async function setValue(driver: DriverInstance, elementUUID: string, text: string, w3cActions = false) {
  if (w3cActions) {
    return await performActions(driver, [buildW3cKeyActions(text)]);
  }
  return adapterFor(driver).setValue(elementUUID, text);
}
export async function clearElement(driver: DriverInstance, elementId: string): Promise<void> {
  return adapterFor(driver).clearElement(elementId);
}
export async function elementClick(driver: DriverInstance, elementUUID: string): Promise<void> {
  return adapterFor(driver).elementClick(elementUUID);
}
export async function findElement(driver: DriverInstance, strategy: string, selector: string): Promise<unknown> {
  return adapterFor(driver).findElement(strategy, selector);
}
export async function findElements(driver: DriverInstance, strategy: string, selector: string): Promise<unknown> {
  return adapterFor(driver).findElements(strategy, selector);
}
export async function getElementRect(driver: DriverInstance, elementUUID: string): Promise<Rect> {
  return adapterFor(driver).getElementRect(elementUUID);
}
export async function getWindowRect(driver: DriverInstance): Promise<Rect> {
  return adapterFor(driver).getWindowRect();
}
export async function performActions(
  driver: DriverInstance,
  operation: StringRecord<any>[] | ActionSequence[],
): Promise<void> {
  return adapterFor(driver).performActions(operation);
}
export async function getPageSource(driver: DriverInstance): Promise<string> {
  return adapterFor(driver).getPageSource();
}
export async function getScreenshot(driver: DriverInstance, elementId?: string): Promise<string> {
  return adapterFor(driver).getScreenshot(elementId);
}
export async function getElementText(driver: DriverInstance, elementUUID: string): Promise<string> {
  return adapterFor(driver).getElementText(elementUUID);
}
export async function getElementAttribute(
  driver: DriverInstance,
  elementUUID: string,
  attribute: string,
): Promise<string | null> {
  return adapterFor(driver).getElementAttribute(elementUUID, attribute);
}
export async function getActiveElement(driver: DriverInstance): Promise<AppiumElement> {
  return adapterFor(driver).getActiveElement();
}
export async function getOrientation(driver: DriverInstance): Promise<'LANDSCAPE' | 'PORTRAIT'> {
  return adapterFor(driver).getOrientation();
}
export async function setOrientation(driver: DriverInstance, orientation: 'LANDSCAPE' | 'PORTRAIT'): Promise<void> {
  return adapterFor(driver).setOrientation(orientation);
}
export async function startRecordingScreen(
  driver: DriverInstance,
  options: IOSRecordingOptions | AndroidRecordingOptions = {},
): Promise<string> {
  return adapterFor(driver).startRecordingScreen(options);
}
export async function stopRecordingScreen(driver: DriverInstance): Promise<string> {
  return adapterFor(driver).stopRecordingScreen();
}
export async function back(driver: DriverInstance): Promise<void> {
  return adapterFor(driver).back();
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
  const {width, height} = await getWindowRect(driver);
  return {width, height};
}
export async function getClipboard(driver: DriverInstance): Promise<string> {
  const result = await execute(driver, 'mobile: getClipboard', {});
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
  await execute(driver, 'mobile: setClipboard', {
    content: base64Content,
    contentType: 'plaintext',
  });
}

/**
 * Perform the "back" action on the device, which typically navigates back in the app or UI.
 * @param driver
 * @returns
 */
interface SimctlExecResponse {
  /** The output of standard out. */
  stdout: string;
  /** The output of standard error. */
  stderr: string;
  /** Return code. */
  code: number;
}
export async function runSimctl(
  driver: DriverInstance,
  command: string,
  args: string[] = [],
  timeout?: number,
): Promise<SimctlExecResponse | undefined> {
  if (getPlatformName(driver) !== PLATFORM.ios) {
    return;
  }

  if (isXCUITestDriverSession(driver)) {
    return await driver.mobileSimctl(command, args, timeout);
  }
  return await execute(driver, 'mobile: simctl', {command, args, timeout});
}
