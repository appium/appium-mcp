import type {HTTPMethod} from '@appium/types';
import type {AndroidUiautomator2Driver} from 'appium-uiautomator2-driver';

import type {DriverAdapter} from '../types.js';

/**
 * Check the current context at call time so a switch takes effect immediately.
 *
 * An Appium server sends most WebDriver requests of such a session to
 * Chromedriver in its HTTP routing layer (see `getProxyAvoidList()` and
 * `CHROME_NO_PROXY` in the UiAutomator2 driver). Embedded sessions call the
 * driver methods directly and skip that layer, and the UiAutomator2 element and
 * source methods always talk to the UiAutomator2 server. The commands that
 * Chromedriver answers on a server must therefore be proxied explicitly here;
 * `proxy` verifies both `driver.chromedriver` and
 * `driver.proxyCommand` so a WebView request cannot silently fall back to
 * native data when Chromedriver is missing.
 */
export function withChromedriver(driver: AndroidUiautomator2Driver, native: DriverAdapter): DriverAdapter {
  async function proxy<T>(url: string, method: HTTPMethod, body?: Record<string, unknown>): Promise<T> {
    if (!driver.chromedriver || !driver.proxyCommand) {
      throw new Error(`Cannot send ${method} ${url} to Chromedriver: the WebView proxy is not active`);
    }
    return (await driver.proxyCommand(url, method, body)) as T;
  }

  function elementRoute(elementUUID: string, suffix = ''): string {
    return `/element/${encodeURIComponent(elementUUID)}${suffix}`;
  }

  return {
    ...native,
    getChromeCapabilities: () => driver.mobileGetChromeCapabilities(),
    getChromeWindowHandle: () => proxy('/window', 'GET'),
    navigateBrowser: (url) => proxy('/url', 'POST', {url}),
    executeWebScript: (script) => proxy('/execute/sync', 'POST', {script, args: []}),
    getPageSource: () => (driver.isWebContext() ? proxy('/source', 'GET') : native.getPageSource()),
    getScreenshot: (id) =>
      id && driver.isWebContext() ? proxy(elementRoute(id, '/screenshot'), 'GET') : native.getScreenshot(id),
    getActiveElement: () => (driver.isWebContext() ? proxy('/element/active', 'GET') : native.getActiveElement()),
    getAlertText: () => (driver.isWebContext() ? proxy('/alert/text', 'GET') : native.getAlertText()),
    findElement: (using, value) =>
      driver.isWebContext() ? proxy('/element', 'POST', {using, value}) : native.findElement(using, value),
    findElements: (using, value) =>
      driver.isWebContext() ? proxy('/elements', 'POST', {using, value}) : native.findElements(using, value),
    async clearElement(id) {
      if (!driver.isWebContext()) {
        return native.clearElement(id);
      }
      await proxy(elementRoute(id, '/clear'), 'POST', {});
    },
    async elementClick(id) {
      if (!driver.isWebContext()) {
        return native.elementClick(id);
      }
      await proxy(elementRoute(id, '/click'), 'POST', {});
    },
    setValue: (id, text) =>
      driver.isWebContext() ? proxy(elementRoute(id, '/value'), 'POST', {text}) : native.setValue(id, text),
    getElementText: (id) =>
      driver.isWebContext() ? proxy(elementRoute(id, '/text'), 'GET') : native.getElementText(id),
    getElementAttribute: (id, attribute) =>
      driver.isWebContext()
        ? proxy(elementRoute(id, '/attribute/' + encodeURIComponent(attribute)), 'GET')
        : native.getElementAttribute(id, attribute),
  };
}
