import {afterEach, beforeEach, describe, expect, jest, test} from '@jest/globals';

import {generateAllElementLocators} from '../locators/generate-all-locators.js';
import {safeDeleteSession, setSession} from '../session-store.js';
import generateLocators from '../tools/test-generation/locators.js';

const html =
  '<html><body><div id="layout"/><input id="email" name="email" type="email"/>' +
  '<button id="submit" name="submit">Submit</button><a href="/help" id="help">Help</a>' +
  '<input type="hidden" id="token"/><div role="button" id="custom"/></body></html>';
let originalNoUI: string | undefined;
beforeEach(() => {
  originalNoUI = process.env.NO_UI;
  process.env.NO_UI = 'true';
});
afterEach(async () => {
  await safeDeleteSession('webview-locators-test');
  if (originalNoUI === undefined) {
    delete process.env.NO_UI;
  } else {
    process.env.NO_UI = originalNoUI;
  }
});

describe('web locator generation', () => {
  test('includes HTML controls and excludes non-interactive containers and hidden inputs', () => {
    const elements = generateAllElementLocators(html, false, 'uiautomator2', {fetchableOnly: true});
    expect(elements.map((element) => element.locators.id)).toEqual(['email', 'submit', 'help', 'custom']);
    expect(elements[0].locators).not.toHaveProperty('class name');
    for (const element of elements) {
      expect(element.locators).not.toHaveProperty('accessibility id');
      expect(element.locators).not.toHaveProperty('-android uiautomator');
      expect(element.locators).not.toHaveProperty('-ios predicate string');
      expect(element.locators.xpath).toBeDefined();
    }
  });

  test.each(['UiAutomator2', 'XCUITest'])(
    'reads the live %s context before generating locators',
    async (automationName) => {
      let currentContext = 'WEBVIEW_app';
      let source = browserSource;
      const driver = {
        sessionId: 'webview-locators-test',
        capabilities: {'appium:automationName': automationName},
        getAppiumContext: jest.fn(async () => currentContext),
        getPageSource: jest.fn(async () => source),
        deleteSession: jest.fn(async () => {}),
      };
      await setSession(driver as never, driver.sessionId);
      let tool: any;
      generateLocators({
        addTool: (definition: unknown) => {
          tool = definition;
        },
      } as never);
      const context = {log: {info: jest.fn(), error: jest.fn()}};
      const webResult = await tool.execute({sessionId: driver.sessionId}, context);
      expect(webResult.isError).toBeFalsy();
      expect(JSON.parse(webResult.content[0].text).interactableElements).toHaveLength(4);

      currentContext = 'NATIVE_APP';
      source =
        automationName === 'UiAutomator2'
          ? '<hierarchy><android.widget.Button content-desc="native"/></hierarchy>'
          : '<XCUIElementTypeApplication><XCUIElementTypeButton name="native"/></XCUIElementTypeApplication>';
      const nativeResult = await tool.execute({sessionId: driver.sessionId}, context);
      expect(nativeResult.isError).toBeFalsy();
      const nativeElements = JSON.parse(nativeResult.content[0].text).interactableElements;
      expect(nativeElements).toHaveLength(1);
      expect(nativeElements[0].locators['accessibility id']).toBe('native');
      expect(driver.getAppiumContext).toHaveBeenCalledTimes(2);
    },
  );
});

const browserSource =
  '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Login</title></head>' +
  '<body><form><input id="email" type="email"><br><button>Sign in</button>' +
  '<button id="dup" name="same">One</button><button id="dup" name="same">Two</button></form></body></html>';

test('HTML void elements and duplicate identifiers yield distinct browser XPath selectors', () => {
  const elements = generateAllElementLocators(browserSource, false, 'uiautomator2', {fetchableOnly: true});
  expect(elements.map((e) => e.locators.id)).toEqual(['email', undefined, undefined, undefined]);
  expect(elements.map((e) => e.locators.xpath)).toEqual([
    '//input[@id="email"]',
    '//form/button[1]',
    '(//button[@name="same"])[1]',
    '(//button[@name="same"])[2]',
  ]);
});

describe('HTML that is not XML', () => {
  const source =
    '<html><head></head><body><svg><clipPath id="round"></clipPath><use xlink:href="#icon"></use></svg><o:p></o:p><a"b></a"b>' +
    '<button id="menu" @click="open = true" :class="state">Menu</button>' +
    '<template><button id="menu"></button></template><noscript><a id="menu" href="/"></a></noscript>' +
    '<input name="two\nlines"></body></html>';

  test('yields locators for the controls that are on the page', () => {
    const elements = generateAllElementLocators(source, false, 'uiautomator2', {fetchableOnly: true});
    expect(elements.map((e) => e.locators)).toEqual([
      {id: 'menu', xpath: '//button[@id="menu"]'},
      {xpath: '//input[@name="two\nlines"]'},
    ]);
  });

  test('keeps the case of SVG element names', () => {
    const elements = generateAllElementLocators(source, false, 'uiautomator2', {query: 'clipPath'});
    expect(elements.map((e) => e.tagName)).toEqual(['clipPath']);
  });

  test('can be searched by the value of any attribute', () => {
    const elements = generateAllElementLocators(source, false, 'uiautomator2', {query: 'open = true'});
    expect(elements.map((e) => e.locators.id)).toEqual(['menu']);
  });
});
