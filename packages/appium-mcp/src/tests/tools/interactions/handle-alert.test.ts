import {describe, test, expect, jest, beforeEach} from '@jest/globals';

import type {DriverAdapter} from '../../../drivers/types.js';

jest.unstable_mockModule('../../../persistence.js', () => ({
  readPersistedSession: jest.fn(async () => null),
  removePersistedSession: jest.fn(async () => {}),
}));

jest.unstable_mockModule('../../../session-store.js', () => ({
  getDriver: jest.fn(),
  setSession: jest.fn(),
  getPlatformName: jest.fn(() => 'Android'),
  PLATFORM: {ios: 'iOS', android: 'Android'},
}));

const commands = {
  elementClick: jest.fn(async (_id: string) => {}),
  execute: jest.fn(async () => {}),
  findElement: jest.fn<DriverAdapter['findElement']>(),
  getAlertText: jest.fn<DriverAdapter['getAlertText']>(),
  getPageSource: jest.fn(async () => '<hierarchy/>'),
};
jest.unstable_mockModule('../../../drivers/adapter.js', () => ({adapterFor: () => commands}));

jest.unstable_mockModule('../../../locators/generate-all-locators.js', () => ({
  generateAllElementLocators: jest.fn(() => [
    {
      text: 'OK',
      contentDesc: 'OK',
      clickable: true,
      locators: {
        'accessibility id': 'OK',
        xpath: '//Button[@text="OK"]',
        '-android uiautomator': 'new UiSelector().text("OK")',
      },
    },
  ]),
}));

const {getDriver} = await import('../../../session-store.js');
const {elementClick, findElement, getAlertText} = commands;

const mockGetDriver = getDriver as jest.MockedFunction<typeof getDriver>;
const mockElementClick = elementClick as jest.MockedFunction<typeof elementClick>;
const mockFindElement = findElement as jest.MockedFunction<typeof findElement>;
const mockGetAlertText = getAlertText as jest.MockedFunction<typeof getAlertText>;

// A remote WebDriver client resolves a missing element as this object instead
// of throwing; the raw driver.findElement path would treat it as a real hit.
const SWALLOWED_NO_SUCH_ELEMENT = {
  error: 'no such element',
  message: 'An element could not be located on the page',
};

const mockServer = {addTool: jest.fn()} as any;

async function loadTool(): Promise<{
  execute: (...args: any[]) => Promise<any>;
}> {
  const mod = await import('../../../tools/interactions/handle-alert.js');
  mod.default(mockServer);
  return (mockServer.addTool as jest.MockedFunction<any>).mock.calls.at(-1)?.[0];
}

function textFromResult(result: {content: Array<{type: string; text?: string}>}): string | undefined {
  const block = result.content[0];
  return block && 'text' in block ? block.text : undefined;
}

describe('appium_alert', () => {
  beforeEach(() => {
    mockGetDriver.mockReturnValue({
      findElement: jest.fn(async () => SWALLOWED_NO_SUCH_ELEMENT),
    } as any);
    mockElementClick.mockReset();
    mockFindElement.mockReset();
    mockGetAlertText.mockReset();
  });

  test('does not click when findElement re-throws a swallowed remote error', async () => {
    // command.findElement surfaces the W3C "no such element" a remote client
    // otherwise resolves silently, so the locator loop must treat it as a miss.
    mockFindElement.mockRejectedValue(Object.assign(new Error('no such element'), {name: 'no such element'}));

    const tool = await loadTool();
    const result = await tool.execute({action: 'accept', buttonLabel: 'OK'}, undefined);

    expect(result.isError).toBe(true);
    expect(textFromResult(result)).toContain('Could not find element');
    expect(mockFindElement.mock.calls).toEqual([
      ['accessibility id', 'OK'],
      ['xpath', '//Button[@text="OK"]'],
    ]);
    expect(mockElementClick).not.toHaveBeenCalled();
  });

  test('clicks the resolved W3C element id when findElement succeeds', async () => {
    mockFindElement.mockResolvedValue({
      'element-6066-11e4-a52e-4f735466cecf': 'el-1',
    });

    const tool = await loadTool();
    const result = await tool.execute({action: 'accept', buttonLabel: 'OK'}, undefined);

    expect(result.isError).toBeFalsy();
    expect(mockElementClick).toHaveBeenCalledWith('el-1');
  });

  test('clicks the legacy ELEMENT id when findElement returns it', async () => {
    mockFindElement.mockResolvedValue({ELEMENT: 'legacy-el-1'});

    const tool = await loadTool();
    const result = await tool.execute({action: 'accept', buttonLabel: 'OK'}, undefined);

    expect(result.isError).toBeFalsy();
    expect(mockElementClick).toHaveBeenCalledWith('legacy-el-1');
  });

  test('reports a missing dialog when XCUITest returns null in a WebView', async () => {
    mockGetAlertText.mockResolvedValueOnce(null);
    const tool = await loadTool();
    const result = await tool.execute({action: 'get_text'}, undefined);

    expect(result.isError).toBe(true);
    expect(textFromResult(result)).toContain('no such alert');
  });

  test('an alert with an empty message is still present', async () => {
    mockGetAlertText.mockResolvedValueOnce('');
    const tool = await loadTool();
    const result = await tool.execute({action: 'get_text'}, undefined);

    expect(result.isError).toBeFalsy();
    expect(textFromResult(result)).toContain('has no text');
  });

  test('routes action=get_text through adapterFor and surfaces alert errors', async () => {
    mockGetDriver.mockReturnValue({
      getAlertText: jest.fn(async () => ({error: 'no such alert', message: 'no such alert'})),
    } as any);
    mockGetAlertText.mockRejectedValueOnce(Object.assign(new Error('no such alert'), {name: 'no such alert'}));

    const tool = await loadTool();
    const failure = await tool.execute({action: 'get_text'}, undefined);

    expect(failure.isError).toBe(true);
    expect(textFromResult(failure)).toContain('Failed alert action (action=get_text)');
    expect(textFromResult(failure)).toContain('no such alert');

    mockGetAlertText.mockResolvedValueOnce('Allow notifications?');
    const success = await tool.execute({action: 'get_text'}, undefined);

    expect(success.isError).toBeFalsy();
    expect(textFromResult(success)).toBe('Alert text: "Allow notifications?"');
  });
});
