import {afterEach, beforeEach, describe, test, expect, jest} from '@jest/globals';

jest.unstable_mockModule('../drivers/identity', () => ({
  getPlatformName: jest.fn(),
  isAndroidUiautomator2DriverSession: jest.fn(() => false),
  isRemoteDriverSession: jest.fn(() => true),
  isXCUITestDriverSession: jest.fn(() => false),
  PLATFORM: {ios: 'iOS', android: 'Android'},
  getCurrentContext: jest.fn(),
  getSessionInfo: jest.fn(),
}));

const {adapterFor} = await import('../drivers/adapter.js');
const {setValue, getWindowSize} = await import('../command.js');

describe('remote read retries', () => {
  const disconnect = Object.assign(new Error('lost'), {code: 'ECONNRESET', opts: {method: 'GET'}});

  test('stops after the second failure and reports the latest error', async () => {
    const last = Object.assign(new Error('again'), {code: 'ETIMEDOUT', opts: {method: 'GET'}});
    const getPageSource = jest.fn<() => Promise<string>>().mockRejectedValueOnce(disconnect).mockRejectedValue(last);
    await expect(adapterFor({getPageSource} as never).getPageSource()).rejects.toBe(last);
    expect(getPageSource).toHaveBeenCalledTimes(2);
  });

  test('checks the response of the second attempt for protocol errors', async () => {
    const getElementText = jest
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(disconnect)
      .mockResolvedValue({error: 'invalid session id', message: 'expired'});
    await expect(adapterFor({getElementText} as never).getElementText('e')).rejects.toMatchObject({
      name: 'invalid session id',
    });
    expect(getElementText).toHaveBeenCalledTimes(2);
  });

  test.each([
    new Error('ECONNRESET'),
    Object.assign(new Error(), {code: 'ECONNRESET'}),
    Object.assign(new Error(), {code: 'ECONNRESET', opts: {method: 'POST'}}),
    Object.assign(new Error(), {code: 'ABORT_ERR', opts: {method: 'GET'}}),
    Object.assign(new Error(), {name: 'timeout', code: 'ETIMEDOUT', opts: {method: 'GET'}}),
    Object.assign(new Error(), {error: 'invalid session id', code: 'ECONNRESET', opts: {method: 'GET'}}),
  ])('does not retry ambiguous or protocol failures (%p)', async (failure) => {
    const getWindowRect = jest.fn<() => Promise<never>>().mockRejectedValue(failure);
    await expect(adapterFor({getWindowRect} as never).getWindowRect()).rejects.toBe(failure);
    expect(getWindowRect).toHaveBeenCalledTimes(1);
  });

  test('does not retry a slow read', async () => {
    const clock = jest.spyOn(performance, 'now').mockReturnValueOnce(0).mockReturnValue(1000);
    try {
      const getPageSource = jest.fn<() => Promise<never>>().mockRejectedValue(disconnect);
      await expect(adapterFor({getPageSource} as never).getPageSource()).rejects.toBe(disconnect);
      expect(getPageSource).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
    }
  });

  test('never repeats an element screenshot even on GET because it may scroll', async () => {
    const takeElementScreenshot = jest.fn<() => Promise<never>>().mockRejectedValue(disconnect);
    await expect(adapterFor({takeElementScreenshot} as never).getScreenshot('e')).rejects.toBe(disconnect);
    expect(takeElementScreenshot).toHaveBeenCalledTimes(1);
  });
});

// What the remote client resolves with when it swallows a WebDriver error.
const REMOTE_COMMAND_ERROR = {
  error: 'unknown command',
  message: 'Unsupported execute method "mobile: isAppInstalled"',
};

// What the remote client resolves with when it swallows a "no such element" 404.
const NO_SUCH_ELEMENT_VALUE = {
  error: 'no such element',
  message: 'An element could not be located on the page using the given search parameters',
  stacktrace: 'io.appium...ElementNotFoundException',
};

describe('findElement: normalizes remote "no such element"', () => {
  test('re-throws when the client returns a "no such element" value', async () => {
    const driver = {
      findElement: jest.fn(async () => ({
        error: 'no such element',
        message: 'An element could not be located on the page using the given search parameters',
        stacktrace: 'io.appium...ElementNotFoundException',
      })),
    };

    await expect(adapterFor(driver as never).findElement('accessibility id', 'zzz-not-here')).rejects.toThrow(
      /could not be located/i,
    );
  });

  test('returns the element unchanged when a real id is present', async () => {
    const el = {
      'element-6066-11e4-a52e-4f735466cecf': 'abc',
      ELEMENT: 'abc',
    };
    const driver = {findElement: jest.fn(async () => el)};

    await expect(adapterFor(driver as never).findElement('id', 'real')).resolves.toBe(el);
  });
});

describe('element commands: re-throw swallowed remote "no such element"', () => {
  test('setValue re-throws when elementSendKeys returns an error value', async () => {
    const driver = {
      elementSendKeys: jest.fn(async () => NO_SUCH_ELEMENT_VALUE),
    };
    await expect(setValue(driver as never, 'bad', 'hi')).rejects.toThrow(/could not be located/i);
  });

  test('setValue resolves normally when keys are sent', async () => {
    const driver = {elementSendKeys: jest.fn(async () => undefined)};
    await expect(setValue(driver as never, 'el', 'hi')).resolves.toBeUndefined();
  });

  test('getElementText re-throws swallowed error, returns text otherwise', async () => {
    await expect(
      adapterFor({getElementText: jest.fn(async () => NO_SUCH_ELEMENT_VALUE)} as never).getElementText('bad'),
    ).rejects.toThrow(/could not be located/i);
    await expect(
      adapterFor({getElementText: jest.fn(async () => 'hello')} as never).getElementText('el'),
    ).resolves.toBe('hello');
  });

  test('getElementAttribute re-throws swallowed error; passes null/value through', async () => {
    await expect(
      adapterFor({
        getElementAttribute: jest.fn(async () => NO_SUCH_ELEMENT_VALUE),
      } as never).getElementAttribute('bad', 'enabled'),
    ).rejects.toThrow(/could not be located/i);
    await expect(
      adapterFor({getElementAttribute: jest.fn(async () => null)} as never).getElementAttribute('el', 'value'),
    ).resolves.toBeNull();
    await expect(
      adapterFor({getElementAttribute: jest.fn(async () => 'true')} as never).getElementAttribute('el', 'enabled'),
    ).resolves.toBe('true');
  });

  test('getActiveElement re-throws swallowed error, returns element otherwise', async () => {
    await expect(
      adapterFor({
        getActiveElement: jest.fn(async () => NO_SUCH_ELEMENT_VALUE),
      } as never).getActiveElement(),
    ).rejects.toThrow(/could not be located/i);
    const el = {'element-6066-11e4-a52e-4f735466cecf': 'abc'};
    await expect(adapterFor({getActiveElement: jest.fn(async () => el)} as never).getActiveElement()).resolves.toBe(el);
  });

  test('elementClick re-throws swallowed error, resolves otherwise', async () => {
    await expect(
      adapterFor({elementClick: jest.fn(async () => NO_SUCH_ELEMENT_VALUE)} as never).elementClick('bad'),
    ).rejects.toThrow(/could not be located/i);
    await expect(
      adapterFor({elementClick: jest.fn(async () => undefined)} as never).elementClick('el'),
    ).resolves.toBeUndefined();
  });

  test('getElementRect re-throws swallowed error, returns rect otherwise', async () => {
    await expect(
      adapterFor({getElementRect: jest.fn(async () => NO_SUCH_ELEMENT_VALUE)} as never).getElementRect('bad'),
    ).rejects.toThrow(/could not be located/i);
    const rect = {x: 0, y: 0, width: 100, height: 40};
    await expect(adapterFor({getElementRect: jest.fn(async () => rect)} as never).getElementRect('el')).resolves.toBe(
      rect,
    );
  });

  test('getScreenshot(elementId) re-throws swallowed error, returns base64 otherwise', async () => {
    await expect(
      adapterFor({
        takeElementScreenshot: jest.fn(async () => NO_SUCH_ELEMENT_VALUE),
      } as never).getScreenshot('bad'),
    ).rejects.toThrow(/could not be located/i);
    await expect(
      adapterFor({takeElementScreenshot: jest.fn(async () => 'base64png')} as never).getScreenshot('el'),
    ).resolves.toBe('base64png');
  });

  test('preserves the W3C error code as the error name (for classifyError)', async () => {
    await expect(
      adapterFor({getElementText: jest.fn(async () => NO_SUCH_ELEMENT_VALUE)} as never).getElementText('bad'),
    ).rejects.toMatchObject({name: 'no such element'});
  });
});

describe('execute: normalizes swallowed remote WebDriver errors', () => {
  test('re-throws when executeScript returns an error value', async () => {
    const driver = {
      executeScript: jest.fn(async () => REMOTE_COMMAND_ERROR),
    };

    await expect(
      adapterFor(driver as never).execute('mobile: isAppInstalled', {appId: 'com.example.app'}),
    ).rejects.toThrow(/Unsupported execute method/i);
  });

  test('returns successful executeScript results unchanged', async () => {
    const driver = {
      executeScript: jest.fn(async () => false),
    };

    await expect(
      adapterFor(driver as never).execute('mobile: isAppInstalled', {appId: 'com.example.app'}),
    ).resolves.toBe(false);

    driver.executeScript.mockResolvedValueOnce(true);
    await expect(
      adapterFor(driver as never).execute('mobile: isAppInstalled', {appId: 'com.example.app'}),
    ).resolves.toBe(true);
  });

  test('preserves the W3C error code as the error name (for classifyError)', async () => {
    const driver = {
      executeScript: jest.fn(async () => REMOTE_COMMAND_ERROR),
    };

    await expect(
      adapterFor(driver as never).execute('mobile: isAppInstalled', {appId: 'com.example.app'}),
    ).rejects.toMatchObject({
      name: 'unknown command',
    });
  });
});

describe('queryAppState: uses execute() on remote clients', () => {
  test('re-throws swallowed remote errors instead of returning NaN', async () => {
    const driver = {
      executeScript: jest.fn(async () => ({
        error: 'unknown command',
        message: 'mobile: queryAppState is not supported',
      })),
    };

    await expect(adapterFor(driver as never).queryAppState('com.example.app')).rejects.toThrow(/not supported/i);
  });
});

describe('remote command wrappers: re-throw swallowed WebDriver errors', () => {
  test('performActions re-throws swallowed error values', async () => {
    await expect(
      adapterFor({performActions: jest.fn(async () => NO_SUCH_ELEMENT_VALUE)} as never).performActions([]),
    ).rejects.toThrow(/could not be located/i);
  });

  test('full-screen getScreenshot re-throws swallowed error values', async () => {
    await expect(
      adapterFor({takeScreenshot: jest.fn(async () => NO_SUCH_ELEMENT_VALUE)} as never).getScreenshot(),
    ).rejects.toThrow(/could not be located/i);
    await expect(adapterFor({takeScreenshot: jest.fn(async () => 'base64png')} as never).getScreenshot()).resolves.toBe(
      'base64png',
    );
  });

  test('getSessionDriverSettings rejects a resolved WebDriver error and preserves settings', async () => {
    const settings = {waitForIdleTimeout: 0, ignoreUnimportantViews: false};
    const getSettings = jest
      .fn<() => Promise<unknown>>()
      .mockResolvedValueOnce(NO_SUCH_ELEMENT_VALUE)
      .mockResolvedValueOnce(settings);
    const commands = adapterFor({getSettings} as never);

    await expect(commands.getSessionDriverSettings()).rejects.toMatchObject({
      name: NO_SUCH_ELEMENT_VALUE.error,
      message: NO_SUCH_ELEMENT_VALUE.message,
    });
    await expect(commands.getSessionDriverSettings()).resolves.toEqual(settings);
  });

  test('getAlertText re-throws swallowed error values and returns alert text otherwise', async () => {
    await expect(
      adapterFor({
        getAlertText: jest.fn(async () => ({error: 'no such alert', message: 'no such alert'})),
      } as never).getAlertText(),
    ).rejects.toMatchObject({name: 'no such alert', message: 'no such alert'});
    await expect(
      adapterFor({getAlertText: jest.fn(async () => 'Confirm?') as never} as never).getAlertText(),
    ).resolves.toBe('Confirm?');
  });

  test('getPageSource re-throws swallowed error values', async () => {
    await expect(
      adapterFor({getPageSource: jest.fn(async () => NO_SUCH_ELEMENT_VALUE)} as never).getPageSource(),
    ).rejects.toThrow(/could not be located/i);
    await expect(adapterFor({getPageSource: jest.fn(async () => '<xml/>')} as never).getPageSource()).resolves.toBe(
      '<xml/>',
    );
  });

  test('getWindowRect re-throws swallowed error values', async () => {
    await expect(
      adapterFor({getWindowRect: jest.fn(async () => NO_SUCH_ELEMENT_VALUE)} as never).getWindowRect(),
    ).rejects.toThrow(/could not be located/i);
    const rect = {x: 0, y: 0, width: 320, height: 640};
    await expect(adapterFor({getWindowRect: jest.fn(async () => rect)} as never).getWindowRect()).resolves.toBe(rect);
  });

  // Without the guard the error value destructures to undefined width/height,
  // which surfaces as NaN in the gesture maths instead of a real failure.
  test('getWindowSize re-throws swallowed error values', async () => {
    await expect(getWindowSize({getWindowRect: jest.fn(async () => NO_SUCH_ELEMENT_VALUE)} as never)).rejects.toThrow(
      /could not be located/i,
    );
    await expect(
      getWindowSize({getWindowRect: jest.fn(async () => ({x: 0, y: 0, width: 320, height: 640}))} as never),
    ).resolves.toEqual({width: 320, height: 640});
  });

  test('getOrientation re-throws swallowed error values', async () => {
    await expect(
      adapterFor({getOrientation: jest.fn(async () => NO_SUCH_ELEMENT_VALUE)} as never).getOrientation(),
    ).rejects.toThrow(/could not be located/i);
    await expect(adapterFor({getOrientation: jest.fn(async () => 'PORTRAIT')} as never).getOrientation()).resolves.toBe(
      'PORTRAIT',
    );
  });

  test('setOrientation re-throws swallowed error values', async () => {
    await expect(
      adapterFor({setOrientation: jest.fn(async () => NO_SUCH_ELEMENT_VALUE)} as never).setOrientation('LANDSCAPE'),
    ).rejects.toThrow(/could not be located/i);
    await expect(
      adapterFor({setOrientation: jest.fn(async () => undefined)} as never).setOrientation('LANDSCAPE'),
    ).resolves.toBeUndefined();
  });

  test('back re-throws swallowed error values', async () => {
    await expect(adapterFor({back: jest.fn(async () => NO_SUCH_ELEMENT_VALUE)} as never).back()).rejects.toThrow(
      /could not be located/i,
    );
    await expect(adapterFor({back: jest.fn(async () => undefined)} as never).back()).resolves.toBeUndefined();
  });
});

describe('findElements remote responses', () => {
  test.each([
    {elements: []},
    {
      elements: [
        {ELEMENT: 'one', label: 'First'},
        {ELEMENT: 'two', enabled: false},
      ],
    },
  ])('preserves $elements', async ({elements}) => {
    const driver = {findElements: jest.fn(async () => elements)};
    await expect(adapterFor(driver as never).findElements('id', 'items')).resolves.toBe(elements);
  });
  test('rethrows swallowed remote errors', async () => {
    const driver = {findElements: jest.fn(async () => REMOTE_COMMAND_ERROR)};
    await expect(adapterFor(driver as never).findElements('id', 'items')).rejects.toThrow(/Unsupported execute/);
  });
});

describe('embedded UiAutomator2 WebView context: proxies to Chromedriver', () => {
  const W3C_ELEMENT_KEY = 'element-6066-11e4-a52e-4f735466cecf';
  const HTML = '<html><body><button>Go</button></body></html>';

  // The UiAutomator2 methods below talk to the UiAutomator2 server, which only
  // sees the native hierarchy. In a Chromedriver context they must not be used.
  const uia2Methods = () => ({
    getPageSource: jest.fn(async () => '<hierarchy/>'),
    findElement: jest.fn(async (_strategy: string, _selector: string) => ({ELEMENT: 'native'})),
    findElements: jest.fn(async (_strategy: string, _selector: string) => [{ELEMENT: 'native'}]),
    click: jest.fn(async () => undefined),
    getText: jest.fn(async () => 'native text'),
    getAttribute: jest.fn(async () => 'native attr'),
    setValue: jest.fn(async () => undefined),
    active: jest.fn(async () => ({ELEMENT: 'native'})),
    getAlertText: jest.fn(async () => 'native alert'),
    getElementScreenshot: jest.fn(async () => 'native png'),
    getElementRect: jest.fn(async () => ({x: 1, y: 2, width: 3, height: 4})),
    performActions: jest.fn(async () => undefined),
    execute: jest.fn(async () => 'executed'),
    getScreenshot: jest.fn(async () => 'full png'),
    getWindowRect: jest.fn(async () => ({x: 0, y: 0, width: 320, height: 640})),
    getOrientation: jest.fn(async () => 'PORTRAIT'),
  });

  const proxyResponses: Record<string, unknown> = {
    '/source': HTML,
    '/element': {[W3C_ELEMENT_KEY]: 'web-1'},
    '/element/active': {[W3C_ELEMENT_KEY]: 'web-1'},
    '/alert/text': 'web alert',
    '/elements': [{[W3C_ELEMENT_KEY]: 'web-1'}, {[W3C_ELEMENT_KEY]: 'web-2'}],
    '/element/web-1/text': 'Go',
    '/element/web-1/attribute/type': 'submit',
    '/element/web-1/screenshot': 'web png',
  };

  type ProxyCommand = (url: string, method: string, body?: unknown) => Promise<unknown>;
  type Driver = ReturnType<typeof uia2Methods> & {
    chromedriver?: object;
    isWebContext: () => boolean;
    proxyCommand: jest.Mock<ProxyCommand>;
  };

  const webviewDriver = (): Driver => ({
    ...uia2Methods(),
    chromedriver: {},
    isWebContext: () => true,
    proxyCommand: jest.fn<ProxyCommand>(async (url) => proxyResponses[url] ?? null),
  });

  const nativeDriver = (): Driver => ({
    ...uia2Methods(),
    chromedriver: undefined,
    isWebContext: () => false,
    proxyCommand: jest.fn<ProxyCommand>(async () => null),
  });

  beforeEach(async () => {
    const {isAndroidUiautomator2DriverSession, isRemoteDriverSession} = await import('../drivers/identity.js');
    jest.mocked(isAndroidUiautomator2DriverSession).mockReturnValue(true);
    jest.mocked(isRemoteDriverSession).mockReturnValue(false);
  });

  afterEach(async () => {
    const {isAndroidUiautomator2DriverSession, isRemoteDriverSession, isXCUITestDriverSession} =
      await import('../drivers/identity.js');
    jest.mocked(isAndroidUiautomator2DriverSession).mockReset().mockReturnValue(false);
    jest.mocked(isRemoteDriverSession).mockReset().mockReturnValue(true);
    jest.mocked(isXCUITestDriverSession).mockReset().mockReturnValue(false);
  });

  const cases: {
    name: string;
    run: (d: Driver) => Promise<unknown>;
    route: [url: string, method: string, body: unknown];
    expected: unknown;
    uia2: keyof ReturnType<typeof uia2Methods>;
  }[] = [
    {
      name: 'getPageSource',
      run: (d) => adapterFor(d as never).getPageSource(),
      route: ['/source', 'GET', undefined],
      expected: HTML,
      uia2: 'getPageSource',
    },
    {
      name: 'findElement',
      run: (d) => adapterFor(d as never).findElement('css selector', 'button'),
      route: ['/element', 'POST', {using: 'css selector', value: 'button'}],
      expected: {[W3C_ELEMENT_KEY]: 'web-1'},
      uia2: 'findElement',
    },
    {
      name: 'findElements',
      run: (d) => adapterFor(d as never).findElements('xpath', '//button'),
      route: ['/elements', 'POST', {using: 'xpath', value: '//button'}],
      expected: [{[W3C_ELEMENT_KEY]: 'web-1'}, {[W3C_ELEMENT_KEY]: 'web-2'}],
      uia2: 'findElements',
    },
    {
      name: 'elementClick',
      run: (d) => adapterFor(d as never).elementClick('web-1'),
      route: ['/element/web-1/click', 'POST', {}],
      expected: undefined,
      uia2: 'click',
    },
    {
      name: 'getElementText',
      run: (d) => adapterFor(d as never).getElementText('web-1'),
      route: ['/element/web-1/text', 'GET', undefined],
      expected: 'Go',
      uia2: 'getText',
    },
    {
      name: 'getElementAttribute',
      run: (d) => adapterFor(d as never).getElementAttribute('web-1', 'type'),
      route: ['/element/web-1/attribute/type', 'GET', undefined],
      expected: 'submit',
      uia2: 'getAttribute',
    },
    {
      name: 'setValue',
      run: (d) => setValue(d as never, 'web-1', 'hello'),
      route: ['/element/web-1/value', 'POST', {text: 'hello'}],
      expected: null,
      uia2: 'setValue',
    },
    {
      name: 'getActiveElement',
      run: (d) => adapterFor(d as never).getActiveElement(),
      route: ['/element/active', 'GET', undefined],
      expected: {[W3C_ELEMENT_KEY]: 'web-1'},
      uia2: 'active',
    },
    {
      name: 'getScreenshot(elementId)',
      run: (d) => adapterFor(d as never).getScreenshot('web-1'),
      route: ['/element/web-1/screenshot', 'GET', undefined],
      expected: 'web png',
      uia2: 'getElementScreenshot',
    },
    {
      name: 'getAlertText',
      run: (d) => adapterFor(d as never).getAlertText(),
      route: ['/alert/text', 'GET', undefined],
      expected: 'web alert',
      uia2: 'getAlertText',
    },
  ];

  test.each(cases)('$name goes to Chromedriver in a WebView context', async ({run, route, expected, uia2}) => {
    const driver = webviewDriver();
    await expect(run(driver)).resolves.toEqual(expected);
    expect(driver.proxyCommand).toHaveBeenCalledTimes(1);
    expect(driver.proxyCommand).toHaveBeenCalledWith(...route);
    expect(driver[uia2]).not.toHaveBeenCalled();
  });

  test.each(cases)('$name stays on the UiAutomator2 driver in the native context', async ({run, uia2}) => {
    const driver = nativeDriver();
    await run(driver);
    expect(driver[uia2]).toHaveBeenCalledTimes(1);
    expect(driver.proxyCommand).not.toHaveBeenCalled();
  });

  test('sends a web script directly to Chromedriver without mobile arguments', async () => {
    const driver = webviewDriver();
    await adapterFor(driver as never).executeWebScript?.('return document.title');
    expect(driver.proxyCommand).toHaveBeenCalledWith('/execute/sync', 'POST', {
      script: 'return document.title',
      args: [],
    });
    expect(driver.execute).not.toHaveBeenCalled();
  });

  test('fails clearly when no Chromedriver is attached to the web context', async () => {
    const driver = {...webviewDriver(), chromedriver: undefined};
    await expect(adapterFor(driver as never).getPageSource()).rejects.toThrow(/WebView proxy is not active/);
    expect(driver.getPageSource).not.toHaveBeenCalled();
    expect(driver.proxyCommand).not.toHaveBeenCalled();
  });

  test('URL-encodes element ids and attribute names in proxied routes', async () => {
    const driver = webviewDriver();
    await adapterFor(driver as never).getElementAttribute('f.1/2', 'data-x y');
    expect(driver.proxyCommand).toHaveBeenCalledWith('/element/f.1%2F2/attribute/data-x%20y', 'GET', undefined);
  });

  test('propagates Chromedriver errors such as "no such element"', async () => {
    const driver = webviewDriver();
    const err = Object.assign(new Error('no such element: Unable to locate element'), {name: 'NoSuchElementError'});
    driver.proxyCommand.mockRejectedValueOnce(err);
    await expect(adapterFor(driver as never).findElement('css selector', '#missing')).rejects.toBe(err);
  });

  test('fails clearly when the WebView proxy is not wired up', async () => {
    const driver = {...webviewDriver(), proxyCommand: undefined};
    await expect(adapterFor(driver as never).getPageSource()).rejects.toThrow(/WebView proxy is not active/);
    expect(driver.getPageSource).not.toHaveBeenCalled();
  });

  // UiAutomator2 keeps these off Chromedriver (CHROME_NO_PROXY), or Chromedriver
  // would only see the WebView in CSS pixels and coordinates would be wrong.
  test.each([
    {
      name: 'getElementRect',
      run: (d: Driver) => adapterFor(d as never).getElementRect('web-1'),
      uia2: 'getElementRect',
    },
    {name: 'performActions', run: (d: Driver) => adapterFor(d as never).performActions([]), uia2: 'performActions'},
    {name: 'execute', run: (d: Driver) => adapterFor(d as never).execute('mobile: shell', {}), uia2: 'execute'},
    {
      name: 'full-screen getScreenshot',
      run: (d: Driver) => adapterFor(d as never).getScreenshot(),
      uia2: 'getScreenshot',
    },
    {name: 'getWindowRect', run: (d: Driver) => adapterFor(d as never).getWindowRect(), uia2: 'getWindowRect'},
    {name: 'getOrientation', run: (d: Driver) => adapterFor(d as never).getOrientation(), uia2: 'getOrientation'},
  ] as const)('$name stays on the UiAutomator2 driver in a WebView context', async ({run, uia2}) => {
    const driver = webviewDriver();
    await run(driver);
    expect(driver[uia2]).toHaveBeenCalledTimes(1);
    expect(driver.proxyCommand).not.toHaveBeenCalled();
  });

  test('leaves XCUITest sessions alone: their proxyCommand targets WebDriverAgent', async () => {
    const {isAndroidUiautomator2DriverSession, isXCUITestDriverSession} = await import('../drivers/identity.js');
    jest.mocked(isAndroidUiautomator2DriverSession).mockReturnValue(false);
    jest.mocked(isXCUITestDriverSession).mockReturnValue(true);
    const driver = webviewDriver();
    await expect(adapterFor(driver as never).getPageSource()).resolves.toBe('<hierarchy/>');
    await adapterFor(driver as never).findElement('css selector', 'button');
    expect(driver.findElement).toHaveBeenCalledWith('css selector', 'button');
    expect(driver.proxyCommand).not.toHaveBeenCalled();
  });
});

describe('driver setting updates', () => {
  test('skips retired embedded iOS settings and forwards other updates', async () => {
    const {isXCUITestDriverSession} = await import('../drivers/identity.js');

    const driver = {updateSettings: jest.fn()};
    jest.mocked(isXCUITestDriverSession).mockReturnValueOnce(true);
    await adapterFor(driver as never).updateSessionDriverSettings({safariTabBarPosition: 'top'});
    expect(driver.updateSettings).not.toHaveBeenCalled();
    await adapterFor(driver as never).updateSessionDriverSettings({safariTabBarPosition: 'top', nativeWebTap: true});
    expect(driver.updateSettings).toHaveBeenCalledWith({nativeWebTap: true});
  });

  test('lets remote servers handle their own settings', async () => {
    const driver = {updateSettings: jest.fn()};
    await adapterFor(driver as never).updateSessionDriverSettings({safariTabBarPosition: 'top'});
    expect(driver.updateSettings).toHaveBeenCalledWith({safariTabBarPosition: 'top'});
  });
});
