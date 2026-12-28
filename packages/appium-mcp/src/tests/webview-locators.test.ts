import {runInNewContext} from 'node:vm';

import {afterEach, beforeEach, describe, expect, jest, test} from '@jest/globals';

import {generateAllElementLocators} from '../locators/generate-all-locators.js';
import {WEB_ELEMENT_TREE, webElementsToDOM, webPageSourceScript} from '../locators/source-parsing.js';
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

function locatorTool() {
  let tool: any;
  generateLocators({
    addTool: (definition: unknown) => {
      tool = definition;
    },
  } as never);
  const context = {log: {info: jest.fn(), error: jest.fn()}};
  return () => tool.execute({sessionId: 'webview-locators-test'}, context);
}

describe('web locator generation', () => {
  test('reads DOM properties with a legacy Array.from and named form controls', () => {
    class Element {
      constructor(
        readonly tag: string,
        readonly parent: Element | null,
      ) {}
      get localName() {
        return this.tag;
      }
      get parentElement() {
        return this.parent;
      }
      get attributes() {
        return [{name: 'id', value: this.tag}];
      }
    }
    const html = new Element('html', null);
    const form = new Element('form', html);
    Object.defineProperty(form, 'attributes', {value: new Element('input', form)});
    const rows = runInNewContext(`(function () { ${WEB_ELEMENT_TREE} })()`, {
      document: {querySelectorAll: () => [html, form]},
      Node: Element,
      Element,
      Array: {from: (items: unknown[]) => items.slice()},
    });
    expect(rows).toEqual([
      [-1, 'html', ['id', 'html']],
      [0, 'form', ['id', 'form']],
    ]);
  });

  test('limits searchable comments to the saved document element', () => {
    const html = {};
    const markup = '<html><!--inside--></html>';
    const document = {
      documentElement: html,
      querySelectorAll: () => [html],
      createTreeWalker(root: unknown) {
        const inside = {parentElement: html, nodeType: 8, data: 'inside'};
        const outside = {parentElement: null, nodeType: 8, data: 'outside'};
        const nodes = root === html ? [inside] : [inside, outside];
        return {nextNode: () => nodes.shift()};
      },
    };
    const result = runInNewContext(`(function () { ${webPageSourceScript(true)} })()`, {
      document,
      NodeFilter: {SHOW_TEXT: 4, SHOW_COMMENT: 128},
      Node: {prototype: {parentElement: null}},
      Element: {prototype: {localName: 'html', attributes: [], outerHTML: markup}},
    });
    expect(result).toEqual([markup, [[-1, 'html']], [[0, -1, 8, 'inside']]]);
    expect(() => webElementsToDOM([[-1, 'html']], [[-1, -1, 8, 'outside']])).toThrow();
  });

  test('keeps names, attribute values and element order from the browser', () => {
    const document = webElementsToDOM([
      [-1, 'html'],
      [0, 'body'],
      [1, 'svg'],
      [2, 'clipPath'],
      [2, 'use', ['xlink:href', '#icon']],
      [1, 'template'],
      [1, 'button', ['id', 'save'], ['@click', 'open = true'], ['data-key', 'a&b']],
      [1, 'button', ['id', 'save']],
    ]);
    const elements = generateAllElementLocators(document, false, 'chromium', {fetchableOnly: true});
    expect(elements.map((e) => e.locators.xpath)).toEqual(['(//button[@id="save"])[1]', '(//button[@id="save"])[2]']);
    const query = generateAllElementLocators(document, false, 'chromium', {
      query: 'open = true',
      xpathAttributes: ['data-key'],
    });
    expect(query.map((e) => e.locators.xpath)).toEqual(['//button[@data-key="a&b"]']);
    expect(generateAllElementLocators(document, false, 'chromium', {query: 'clippath'})[0].tagName).toBe('clipPath');
  });

  test('rejects a missing parent rather than generating partial locators', () => {
    expect(() =>
      webElementsToDOM([
        [-1, 'html'],
        [4, 'button'],
      ]),
    ).toThrow('Invalid web element parent');
  });

  test('falls back to source only on unsupported commands', async () => {
    const driver = {
      sessionId: 'webview-locators-test',
      capabilities: {browserName: 'chrome'},
      executeScript: jest
        .fn<() => Promise<unknown>>()
        .mockRejectedValueOnce({error: 'unknown command'})
        .mockRejectedValueOnce(new Error('connection reset')),
      getPageSource: jest.fn(async () => html),
      deleteSession: jest.fn(async () => {}),
    };
    await setSession(driver as never, driver.sessionId);
    const run = locatorTool();
    expect((await run()).isError).toBeFalsy();
    expect((await run()).isError).toBe(true);
    expect(driver.getPageSource).toHaveBeenCalledTimes(1);
  });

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

  test.each(['UiAutomator2', 'XCUITest', 'Espresso'])(
    'reads the live %s context before generating locators',
    async (automationName) => {
      let currentContext = 'WEBVIEW_app';
      let source = browserSource;
      const driver = {
        sessionId: 'webview-locators-test',
        capabilities: {'appium:automationName': automationName},
        getAppiumContext: jest.fn(async () => currentContext),
        executeScript: jest.fn<(script: string, args: unknown[]) => Promise<unknown>>().mockResolvedValue([
          [-1, 'html'],
          [0, 'body'],
          [1, 'button', ['id', 'menu']],
        ]),
        getPageSource: jest.fn(async () => source),
        deleteSession: jest.fn(async () => {}),
      };
      await setSession(driver as never, driver.sessionId);
      const run = locatorTool();
      const webResult = await run();
      expect(webResult.isError).toBeFalsy();
      expect(JSON.parse(webResult.content[0].text).interactableElements[0].locators.id).toBe('menu');
      expect(driver.executeScript).toHaveBeenCalledWith(WEB_ELEMENT_TREE, []);
      expect(driver.getPageSource).not.toHaveBeenCalled();

      currentContext = 'NATIVE_APP';
      source =
        automationName !== 'XCUITest'
          ? '<hierarchy><android.widget.Button content-desc="native"/></hierarchy>'
          : '<XCUIElementTypeApplication><XCUIElementTypeButton name="native"/></XCUIElementTypeApplication>';
      const nativeResult = await run();
      expect(nativeResult.isError).toBeFalsy();
      const nativeElements = JSON.parse(nativeResult.content[0].text).interactableElements;
      expect(nativeElements).toHaveLength(1);
      if (automationName !== 'Espresso') {
        expect(nativeElements[0].locators['accessibility id']).toBe('native');
      }
      expect(driver.getAppiumContext).toHaveBeenCalledTimes(2);
      expect(driver.executeScript).toHaveBeenCalledTimes(1);
      expect(driver.getPageSource).toHaveBeenCalledTimes(1);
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
