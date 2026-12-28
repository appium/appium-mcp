import {describe, test, expect, jest} from '@jest/globals';

jest.unstable_mockModule('../../../persistence', () => ({
  readPersistedSession: jest.fn(async () => null),
  removePersistedSession: jest.fn(async () => {}),
}));

jest.unstable_mockModule('../../../session-store', () => ({
  getDriver: jest.fn(),
  setSession: jest.fn(),
  getPlatformName: jest.fn(),
  isAndroidUiautomator2DriverSession: jest.fn(() => false),
  isRemoteDriverSession: jest.fn(() => true),
  isXCUITestDriverSession: jest.fn(() => false),
  PLATFORM: {ios: 'iOS', android: 'Android'},
  getCurrentContext: jest.fn(),
  getSessionInfo: jest.fn(),
}));

jest.unstable_mockModule('../../../logger', () => ({
  log: {debug: () => {}, info: () => {}, warn: () => {}, error: () => {}},
}));

const mockPerformScreenScroll = jest.fn(async () => undefined);

jest.unstable_mockModule('../../../tools/gestures/handlers/swipe-scroll.js', () => ({
  performScreenScroll: mockPerformScreenScroll,
}));

const {handleScrollToElement} = await import('../../../tools/gestures/handlers/scroll-to-element.js');

function resultText(result: {content: Array<{type: string}>}): string {
  return (result.content[0] as unknown as {text: string}).text;
}

const NO_SUCH_ELEMENT = {
  error: 'no such element',
  message: 'An element could not be located on the page using the given search parameters',
};

describe('handleScrollToElement', () => {
  test.each(['timeout', 'invalid session id', 'invalid selector', 'unknown error'])(
    'stops before scrolling on %s even when the message mentions a missing element',
    async (code) => {
      mockPerformScreenScroll.mockClear();
      const driver = {
        findElement: async () => ({error: code, message: 'no such element'}),
        getPageSource: jest.fn(async () => '<app/>'),
      };
      const result = await handleScrollToElement(driver as never, {
        action: 'scroll_to_element',
        strategy: 'xpath',
        selector: '//*',
        maxScrollAttempts: 2,
      });
      expect(result.isError).toBe(true);
      expect(driver.getPageSource).not.toHaveBeenCalled();
      expect(mockPerformScreenScroll).not.toHaveBeenCalled();
    },
  );

  test('does not treat remote swallowed no-such-element as already visible', async () => {
    const remoteDriver = {
      findElement: jest.fn(async () => NO_SUCH_ELEMENT),
      getPageSource: jest
        .fn<() => Promise<string>>()
        .mockResolvedValueOnce('<before/>')
        .mockResolvedValueOnce('<after/>'),
    };
    mockPerformScreenScroll.mockClear();

    const result = await handleScrollToElement(remoteDriver as never, {
      action: 'scroll_to_element',
      strategy: 'accessibility id',
      selector: 'missing',
      maxScrollAttempts: 1,
    });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain('not found after 1 scroll');
    expect(resultText(result)).not.toContain('already visible');
    expect(mockPerformScreenScroll).toHaveBeenCalledTimes(1);
  });

  test('reports already visible when findElement succeeds', async () => {
    const remoteDriver = {
      findElement: jest.fn(async () => ({
        'element-6066-11e4-a52e-4f735466cecf': 'el-1',
      })),
      getPageSource: jest.fn(async () => '<xml/>'),
    };
    mockPerformScreenScroll.mockClear();

    const result = await handleScrollToElement(remoteDriver as never, {
      action: 'scroll_to_element',
      strategy: 'accessibility id',
      selector: 'submit',
      maxScrollAttempts: 1,
    });

    expect(result.isError).toBeFalsy();
    expect(resultText(result)).toContain('already visible');
    expect(mockPerformScreenScroll).not.toHaveBeenCalled();
  });
});
