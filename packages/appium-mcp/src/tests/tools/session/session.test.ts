import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {afterEach, beforeEach, describe, test, expect, jest} from '@jest/globals';

// ── module mocks ──────────────────────────────────────────────────────────────

const mockNewSession = jest.fn<(...args: any[]) => Promise<any>>(async () => ({sessionId: 'remote-session-id'}));

const mockAttachToSession = jest.fn<(options: Record<string, unknown>) => Promise<any>>(
  async (_options: Record<string, unknown>) => ({
    sessionId: 'attached-session-id',
    capabilities: {platformName: 'Android'},
  }),
);

const mockClearSelectedDevice = jest.fn();
let mockSelectedDevicePlatform: 'android' | 'ios' | null = 'ios';
let mockSelectedDevice: string | null = 'device-udid';

jest.unstable_mockModule('../../../session/device-selection', () => ({
  getSelectedLocalDevice: () =>
    mockSelectedDevice
      ? {
          get udid() {
            return mockSelectedDevice;
          },
          get platform() {
            return mockSelectedDevicePlatform;
          },
          get type() {
            return mockSelectedDevicePlatform === 'ios' ? 'simulator' : null;
          },
          get info() {
            return {name: 'iPhone 12', platform: '17.0'};
          },
        }
      : null,
  selectLocalDevice: jest.fn(),
  clearSelectedDevice: mockClearSelectedDevice,
}));

jest.unstable_mockModule('../../../devicemanager/ios-manager', () => ({
  IOSManager: {
    getInstance: () => ({
      getDevicesByType: async (_t: any) => [{udid: 'u1'}],
    }),
  },
}));

jest.unstable_mockModule('../../../logger', () => ({
  log: {debug: () => {}, info: () => {}, warn: () => {}, error: () => {}},
}));

// Appium 4 drivers take the W3C capabilities as the only argument
const mockEmbeddedSession = jest.fn(async (_caps: unknown) => ['android-id', {}]);

const mockInitialSettings = jest.fn(async (_settings: Record<string, unknown>) => {});
const mockEmbeddedDelete = jest.fn(async (_id: string) => {});
const probe = jest.fn(async () => ({x: 0, y: 0, width: 720, height: 1440}));
class MockEmbeddedDriver {
  getCurrentContext = async () => 'NATIVE_APP';
  getWindowRect = probe;
  createSession = mockEmbeddedSession;
  updateSettings = mockInitialSettings;
  deleteSession = mockEmbeddedDelete;
}
jest.unstable_mockModule('appium-uiautomator2-driver', () => ({
  AndroidUiautomator2Driver: class AndroidUiautomator2Driver extends MockEmbeddedDriver {},
}));
jest.unstable_mockModule('appium-xcuitest-driver', () => ({
  XCUITestDriver: class XCUITestDriver extends MockEmbeddedDriver {},
}));
jest.unstable_mockModule('webdriver', () => ({
  CommandRuntimeOptions: class {},
  default: {
    newSession: mockNewSession,
    attachToSession: mockAttachToSession,
  },
}));

jest.unstable_mockModule('../../../persistence', () => ({
  isSessionPersistenceEnabled: jest.fn(() => false),
  readPersistedSession: jest.fn(async () => null),
  removePersistedSession: jest.fn(async () => {}),
  writePersistedSession: jest.fn(async () => {}),
}));
jest.unstable_mockModule('../../../session-store', () => ({
  isAndroidUiautomator2DriverSession: (driver: MockEmbeddedDriver) =>
    driver.constructor.name === 'AndroidUiautomator2Driver',
  isXCUITestDriverSession: (driver: MockEmbeddedDriver) => driver.constructor.name === 'XCUITestDriver',
  isRemoteDriverSession: () => false,
  listPersistedSessions: jest.fn(() => []),
  removePersistedSession: jest.fn(),
  setSession: jest.fn(),
  getDriver: jest.fn(),
  getSessionOwnership: jest.fn(),
  getSessionInfo: jest.fn(),
  getSessionId: jest.fn(),
  listSessions: jest.fn(),
  detachSession: jest.fn(),
  setActiveSession: jest.fn(),
  safeDeleteSession: jest.fn(),
  getPlatformName: jest.fn(),
  PLATFORM: {ios: 'iOS', android: 'Android'},
}));

jest.unstable_mockModule('../../../ui/mcp-ui-utils', () => ({
  createUIResource: jest.fn(() => ({})),
  createSessionDashboardUI: jest.fn(() => ''),
  addUIResourceToResponse: jest.fn((_result: any, _ui: any) => _result),
}));

// ── imports ───────────────────────────────────────────────────────────────────

const {
  getDriver,
  getSessionOwnership,
  getSessionInfo,
  getSessionId,
  listSessions,
  detachSession,
  setActiveSession,
  safeDeleteSession,
  setSession,
} = await import('../../../session-store.js');

const mockGetDriver = getDriver as jest.MockedFunction<typeof getDriver>;
const mockGetSessionOwnership = getSessionOwnership as jest.MockedFunction<typeof getSessionOwnership>;
const mockGetSessionId = getSessionId as jest.MockedFunction<typeof getSessionId>;
const mockListSessions = listSessions as jest.MockedFunction<typeof listSessions>;
const mockDetachSession = detachSession as jest.MockedFunction<typeof detachSession>;
const mockSetActiveSession = setActiveSession as jest.MockedFunction<typeof setActiveSession>;
const mockSafeDeleteSession = safeDeleteSession as jest.MockedFunction<typeof safeDeleteSession>;
const mockSetSession = setSession as jest.MockedFunction<typeof setSession>;

const {createSessionAction, getPortFromUrl, validateRemoteServerUrl} =
  await import('../../../tools/session/create-session.js');

const {buildAndroidCapabilities, buildIOSCapabilities} = await import('../../../session/capabilities.js');
const {assignEmbeddedDriverPorts} = await import('../../../drivers/embedded/ports.js');
const {releaseReservedPorts, reservedPortCount} = await import('../../../utils/ports.js');

// ── tool helper ───────────────────────────────────────────────────────────────

const mockServer = {addTool: jest.fn()} as any;

// Default fetch mock: both capability endpoints return nothing (404-like).
// Individual tests override this for the specific responses they need.
let mockFetch: jest.MockedFunction<typeof fetch>;

beforeEach(() => {
  jest.clearAllMocks();
  mockSelectedDevicePlatform = 'ios';
  mockSelectedDevice = 'device-udid';
  mockGetSessionOwnership.mockReturnValue(null);
  jest.mocked(getSessionInfo).mockReturnValue(null);
  mockAttachToSession.mockResolvedValue({
    sessionId: 'attached-session-id',
    capabilities: {platformName: 'Android'},
  });
  mockFetch = jest.fn<typeof fetch>().mockResolvedValue({
    ok: false,
  } as Response);
  global.fetch = mockFetch;
});

async function getToolExecute(localTasks = false) {
  const {default: session} = await import('../../../tools/session/session.js');
  session(mockServer, localTasks);
  return (mockServer.addTool as jest.MockedFunction<any>).mock.calls.at(-1)?.[0];
}

// ── appium_session_management tool tests ─────────────────────────────────────────────────

describe('explicit local reuse', () => {
  const caps = {'appium:udid': 'serial', 'appium:appPackage': 'example.app', 'appium:noReset': true};
  const create = {action: 'create', platform: 'android', capabilities: JSON.stringify(caps)};
  const reuse = {...create, action: 'reuse', sessionId: 'android-id'};

  async function start() {
    mockSelectedDevice = null;
    mockListSessions.mockReturnValue([]);
    const tool = await getToolExecute(true);
    expect((await tool.execute(create)).isError).toBeFalsy();
    const [driver] = mockSetSession.mock.calls[0];
    jest.mocked(getSessionInfo).mockReturnValue({
      driver,
      sessionId: reuse.sessionId,
      ownership: 'owned',
      isDeletingSession: false,
      currentContext: 'NATIVE_APP',
      metadata: {platform: 'Android', automationName: 'UiAutomator2', deviceName: null, capabilities: caps},
    });
    return tool;
  }

  test.each([
    {'appium:noReset': false, $toolInput: {ignore: ['appium:noReset']}},
    {'appium:udid': 'other', $toolInput: {ignore: ['appium:udid']}},
    {'appium:appPackage': 'other', $toolInput: {ignore: ['appium:appPackage']}},
    {'appium:options': {udid: 'other'}},
  ])('rejects a resolved target that differs from the explicit request: %j', async (android) => {
    const dir = await mkdtemp(join(tmpdir(), 'appium-mcp-reuse-'));
    const previous = process.env.CAPABILITIES_CONFIG;
    try {
      process.env.CAPABILITIES_CONFIG = join(dir, 'caps.json');
      await writeFile(process.env.CAPABILITIES_CONFIG, JSON.stringify({android}));
      const tool = await start();
      expect((await tool.execute(reuse)).isError).toBe(true);
      expect(probe).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) {
        delete process.env.CAPABILITIES_CONFIG;
      } else {
        process.env.CAPABILITIES_CONFIG = previous;
      }
      await rm(dir, {recursive: true, force: true});
    }
  });

  test('checks the existing driver without creating or deleting a session', async () => {
    const tool = await start();
    expect(tool.parameters.safeParse(reuse).success).toBe(true);
    const result = await tool.execute(reuse);
    expect(result.content[0].text).toContain(reuse.sessionId);
    expect(result.isError).toBeFalsy();
    expect(probe).toHaveBeenCalledTimes(1);
    expect(mockEmbeddedSession).toHaveBeenCalledTimes(1);
    expect(mockEmbeddedDelete).not.toHaveBeenCalled();
  });

  test('does not offer reuse by default or share a registry with another server', async () => {
    await start();
    expect((await getToolExecute()).parameters.safeParse(reuse).success).toBe(false);
    expect((await (await getToolExecute(true)).execute(reuse)).isError).toBe(true);
    expect(probe).not.toHaveBeenCalled();
  });

  test('rejects missing or changed inputs before probing the device', async () => {
    const tool = await start();
    for (const change of [
      {sessionId: ''},
      {platform: 'ios'},
      {remoteServerUrl: 'https://example.org'},
      ...[
        {'appium:udid': 'other'},
        {'appium:appPackage': 'other'},
        {'appium:noReset': false},
        {'appium:udid': null},
      ].map((c) => ({capabilities: JSON.stringify({...caps, ...c})})),
    ]) {
      expect((await tool.execute({...reuse, ...change})).isError).toBe(true);
    }
    expect(probe).not.toHaveBeenCalled();
  });

  test('fails closed on a dead driver or session replacement during a probe', async () => {
    const tool = await start();
    probe.mockRejectedValueOnce(new Error('disconnected'));
    expect((await tool.execute(reuse)).isError).toBe(true);
    probe.mockImplementationOnce(async () => {
      jest.mocked(getSessionInfo).mockReturnValue(null);
      return {x: 0, y: 0, width: 720, height: 1440};
    });
    expect((await tool.execute(reuse)).isError).toBe(true);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(mockEmbeddedSession).toHaveBeenCalledTimes(1);
  });
});

describe('embedded session initialization', () => {
  beforeEach(() => {
    mockListSessions.mockReturnValue([]);
  });

  test.each(['iOS', 'tvOS'])(
    'hands the prepared %s bundle to XCUITest with session-owned ports',
    async (platformName) => {
      const hint = {
        ...(platformName === 'tvOS' && {platformName}),
        'appium:udid': 'device-udid',
        'appium:usePreinstalledWDA': true,
        'appium:prebuiltWDAPath': '/cache/WDA.app',
      };
      const tool = await getToolExecute();
      const result = await tool.execute(
        {action: 'create', platform: 'ios', capabilities: JSON.stringify(hint)},
        undefined,
      );
      expect(result.isError).not.toBe(true);
      const args = mockEmbeddedSession.mock.lastCall?.[0];
      expect(args).toMatchObject({
        alwaysMatch: {
          ...hint,
          platformName,
          'appium:platformVersion': '17.0',
          'appium:wdaLocalPort': expect.any(Number),
          'appium:mjpegServerPort': expect.any(Number),
        },
      });
      for (const name of ['webDriverAgentUrl', 'usePrebuiltWDA', 'wdaStartupRetries', 'wdaStartupRetryInterval']) {
        expect(args).not.toHaveProperty(['alwaysMatch', `appium:${name}`]);
      }
    },
  );

  test('reports the driver error when XCUITest rejects the runtime for preinstalled WDA', async () => {
    const message = 'Preinstalled WDA is unsupported on this runtime';
    mockEmbeddedSession.mockRejectedValueOnce(new Error(message));
    const capabilities = {
      'appium:platformVersion': '16.4',
      'appium:usePreinstalledWDA': true,
      'appium:prebuiltWDAPath': '/cache/WDA.app',
    };
    const result = await createSessionAction({platform: 'ios', capabilities});
    expect(mockEmbeddedSession.mock.lastCall?.[0]).toMatchObject({alwaysMatch: capabilities});
    expect(result.isError).toBe(true);
    expect(result.content[0]).toMatchObject({text: expect.stringContaining(message)});
  });

  test.each([
    {'appium:webDriverAgentUrl': 'http://localhost:8100'},
    {'appium:options': {webDriverAgentUrl: 'http://localhost:8100'}},
    {'appium:options': {'appium:webDriverAgentUrl': 'http://localhost:8100'}},
  ])('rejects an external WDA mixed with preinstalled hints before consuming device selection', async (config) => {
    await expect(
      buildIOSCapabilities(config, {'appium:usePreinstalledWDA': true, 'appium:prebuiltWDAPath': '/WDA.app'}, false),
    ).rejects.toThrow('webDriverAgentUrl');
    expect(mockClearSelectedDevice).not.toHaveBeenCalled();
  });

  test.each(['webDriverAgentUrl', 'appium:webDriverAgentUrl'])(
    'passes grouped %s directly to XCUITest without allocating ports',
    async (key) => {
      const url = 'http://localhost:8100';
      const capabilities = {'appium:webDriverAgentUrl': 'http://localhost:8200', 'appium:options': {[key]: url}};
      const result = await createSessionAction({platform: 'ios', capabilities});
      expect(result.isError).not.toBe(true);
      const args = mockEmbeddedSession.mock.lastCall?.[0];
      expect(args).toMatchObject({alwaysMatch: {'appium:webDriverAgentUrl': url}});
      for (const name of ['usePrebuiltWDA', 'wdaLocalPort', 'mjpegServerPort']) {
        expect(args).not.toHaveProperty(['alwaysMatch', `appium:${name}`]);
      }
    },
  );

  test('passes grouped preinstalled WDA options and explicit ports to the embedded driver', async () => {
    const options = {
      usePreinstalledWDA: true,
      'appium:prebuiltWDAPath': '/cache/WDA.app',
      wdaLocalPort: 8123,
      mjpegServerPort: 9234,
      'settings[pageSourceExcludedAttributes]': '',
    };
    const result = await createSessionAction({platform: 'ios', capabilities: {'appium:options': options}});
    expect(result.isError).not.toBe(true);
    const args = mockEmbeddedSession.mock.lastCall?.[0];
    expect(args).toMatchObject({
      alwaysMatch: {
        'appium:usePreinstalledWDA': true,
        'appium:prebuiltWDAPath': '/cache/WDA.app',
        'appium:wdaLocalPort': 8123,
        'appium:mjpegServerPort': 9234,
      },
    });
    expect(args).not.toHaveProperty(['alwaysMatch', 'appium:usePrebuiltWDA']);
    expect(mockInitialSettings.mock.lastCall?.[0]).toMatchObject({pageSourceExcludedAttributes: ''});
  });

  test('keeps configured WDA options when other options are supplied and leaves remote groups alone', async () => {
    const config = {'appium:options': {webDriverAgentUrl: 'http://localhost:8100'}};
    const local = await buildIOSCapabilities(config, {'appium:options': {deviceName: 'Simulator'}}, false);
    expect(local['appium:webDriverAgentUrl']).toBe(config['appium:options'].webDriverAgentUrl);
    expect(local).not.toHaveProperty('appium:usePrebuiltWDA');
    expect(await buildIOSCapabilities(config, undefined, true)).toMatchObject(config);
  });

  test.each(['android', 'ios'] as const)(
    'applies initial settings before registering the %s session',
    async (platform) => {
      mockSelectedDevice = null;
      const result = await createSessionAction({
        platform,
        capabilities: {
          'appium:timeouts': {implicit: '5000'},
          'appium:settings': {waitForIdleTimeout: 7, safariTabBarPosition: 'top'},
          'appium:options': {'settings[animationCoolOffTimeout]': 2},
        },
      });
      expect(result.isError).not.toBe(true);
      const args = mockEmbeddedSession.mock.lastCall?.[0];
      expect(args).toMatchObject({alwaysMatch: {'appium:timeouts': {implicit: 5000}}});
      expect(args).not.toHaveProperty(['alwaysMatch', 'appium:settings']);
      const applied = mockInitialSettings.mock.lastCall?.[0];
      expect(applied).toMatchObject({waitForIdleTimeout: 7, animationCoolOffTimeout: 2});
      if (platform === 'ios') {
        expect(applied).not.toHaveProperty('safariTabBarPosition');
      } else {
        expect(applied).toHaveProperty('safariTabBarPosition', 'top');
      }
      expect(mockSetSession.mock.lastCall?.[2]).toHaveProperty(['appium:settings'], applied);
      expect(mockEmbeddedSession.mock.invocationCallOrder[0]).toBeLessThan(
        mockInitialSettings.mock.invocationCallOrder[0],
      );
      expect(mockInitialSettings.mock.invocationCallOrder[0]).toBeLessThan(mockSetSession.mock.invocationCallOrder[0]);
    },
  );

  test('deletes a partially initialized session and preserves the settings error if cleanup fails', async () => {
    mockSelectedDevice = null;
    mockInitialSettings.mockRejectedValueOnce(new Error('invalid setting'));
    mockEmbeddedDelete.mockRejectedValueOnce(new Error('cleanup failed'));
    const result = await createSessionAction({platform: 'android'});
    expect(result.isError).toBe(true);
    expect(result.content[0]).toMatchObject({text: expect.stringContaining('invalid setting')});
    expect(mockEmbeddedDelete).toHaveBeenCalledWith('android-id');
    expect(mockSetSession).not.toHaveBeenCalled();
    expect(reservedPortCount()).toBe(0);
  });
});

describe('operator connection policy integration', () => {
  const originalEnv = {...process.env};
  afterEach(() => {
    process.env = {...originalEnv};
  });

  test.each([
    {
      form: 'top-level',
      rejected: {'appium:systemPort': 8201},
      supplied: {'appium:adbListenAllNetwork': true, 'appium:remoteAdbHost': 'unused'},
    },
    {
      form: 'grouped',
      rejected: {'appium:options': {systemPort: 8201}},
      supplied: {
        'appium:options': {adbListenAllNetwork: true, 'appium:remoteAdbHost': 'unused', deviceName: 'test-device'},
      },
    },
  ])(
    'applies operator JSON rules to $form tool input before invoking the embedded driver',
    async ({form, rejected, supplied}) => {
      const dir = await mkdtemp(join(tmpdir(), 'appium-mcp-policy-'));
      try {
        mockSelectedDevicePlatform = 'android';
        mockListSessions.mockReturnValue([]);
        process.env.CAPABILITIES_CONFIG = join(dir, 'caps.json');
        const config = {
          android: {
            'appium:adbListenAllNetwork': false,
            $toolInput: {
              ignore: ['appium:adbListenAllNetwork', 'appium:remoteAdbHost'],
              reject: ['appium:systemPort'],
            },
          },
        };
        await writeFile(process.env.CAPABILITIES_CONFIG, JSON.stringify(config));
        const tool = await getToolExecute();
        mockSelectedDevice = null;
        const rejectedResult = await tool.execute(
          {action: 'create', platform: 'android', capabilities: JSON.stringify(rejected)},
          undefined,
        );
        expect(rejectedResult.isError).toBe(true);
        expect(rejectedResult.content[0].text).toContain('systemPort');
        expect(rejectedResult.content[0].text).not.toContain('select_device');
        expect(mockEmbeddedSession).not.toHaveBeenCalled();
        const result = await tool.execute(
          {action: 'create', platform: 'android', capabilities: JSON.stringify(supplied)},
          undefined,
        );
        expect(result.isError).not.toBe(true);
        expect(mockEmbeddedSession.mock.lastCall).toHaveLength(1);
        const caps = mockEmbeddedSession.mock.lastCall?.[0];
        expect(caps).toMatchObject({alwaysMatch: {'appium:adbListenAllNetwork': false}});
        expect(caps).not.toHaveProperty(['alwaysMatch', 'appium:remoteAdbHost']);
        if (form === 'grouped') {
          expect(caps).toHaveProperty(['alwaysMatch', 'appium:options'], {deviceName: 'test-device'});
        }
      } finally {
        await rm(dir, {recursive: true, force: true});
      }
    },
  );

  test('requires a remote URL for general sessions before reading configuration', async () => {
    process.env.CAPABILITIES_CONFIG = '/missing/configuration.json';
    const result = await createSessionAction({platform: 'general'});
    expect(result.content[0]).toMatchObject({text: 'platform=general requires remoteServerUrl.'});
  });

  test.each([
    {config: {$toolInput: {}}, platform: 'android' as const, remoteServerUrl: undefined},
    {config: {general: {$toolInput: {}}}, platform: 'general' as const, remoteServerUrl: 'http://localhost:4723'},
  ])('reports misplaced $toolInput in $config', async ({config, platform, remoteServerUrl}) => {
    const dir = await mkdtemp(join(tmpdir(), 'appium-mcp-policy-'));
    try {
      mockSelectedDevice = null;
      process.env.CAPABILITIES_CONFIG = join(dir, 'caps.json');
      await writeFile(process.env.CAPABILITIES_CONFIG, JSON.stringify(config));
      const result = await createSessionAction({platform, remoteServerUrl});
      expect(result.isError).toBe(true);
      expect(result.content[0]).toMatchObject({text: 'Place CAPABILITIES_CONFIG $toolInput under android or ios.'});
      expect(mockNewSession).not.toHaveBeenCalled();
      expect(mockEmbeddedSession).not.toHaveBeenCalled();
    } finally {
      await rm(dir, {recursive: true, force: true});
    }
  });

  test.each([undefined, 'true', 'false'])('sets direct connect %s and disables retries', async (value) => {
    if (value === undefined) {
      delete process.env.REMOTE_SERVER_ENABLE_DIRECT_CONNECT;
    } else {
      process.env.REMOTE_SERVER_ENABLE_DIRECT_CONNECT = value;
    }
    delete process.env.REMOTE_SERVER_URL_ALLOW_REGEX;
    process.env.ALLOW_REMOTE_APP_URLS = 'false';
    mockListSessions.mockReturnValue([]);
    const result = await createSessionAction({
      platform: 'general',
      remoteServerUrl: 'http://localhost:4723',
      capabilities: {'appium:app': 'https://example.test/app.apk'},
    });
    expect(result.isError).not.toBe(true);
    const options = expect.objectContaining({enableDirectConnect: value !== 'false', connectionRetryCount: 0});
    expect(mockNewSession).toHaveBeenCalledWith(options);
    const {attachToRemoteSession} = await import('../../../utils/url.js');
    await attachToRemoteSession({remoteServerUrl: 'http://localhost:4723', sessionId: 'existing', capabilities: {}});
    expect(mockAttachToSession).toHaveBeenCalledWith(options);
  });

  test.each([
    {'appium:app': 'https://example.test/app.ipa'},
    {'appium:otherApps': '["/tmp/local.app","https://example.test/app.ipa"]'},
    {'appium:options': {app: 'https://example.test/app.ipa'}},
  ])('rejects embedded app URLs before creating a driver session', async (capabilities) => {
    process.env.ALLOW_REMOTE_APP_URLS = 'false';
    const result = await createSessionAction({platform: 'ios', capabilities});
    expect(result.isError).toBe(true);
    expect(result.content[0]).toEqual(
      expect.objectContaining({text: expect.stringContaining('ALLOW_REMOTE_APP_URLS=false')}),
    );
    expect(mockNewSession).not.toHaveBeenCalled();
  });
});

describe('appium_session_management tool', () => {
  describe('action: list', () => {
    test('returns "no sessions" when none exist', async () => {
      const tool = await getToolExecute();
      mockListSessions.mockReturnValue([]);

      const result = await tool.execute({action: 'list'}, undefined);
      expect(result.content[0].text).toBe('No active sessions found.');
    });

    test('returns session summary when sessions exist', async () => {
      const tool = await getToolExecute();
      mockListSessions.mockReturnValue([
        {
          sessionId: 'abc123',
          isActive: true,
          ownership: 'owned',
          platform: 'Android',
          automationName: 'UiAutomator2',
          deviceName: 'Pixel 6',
          currentContext: 'NATIVE_APP',
        },
      ] as any);
      mockGetSessionId.mockReturnValue('abc123');
      mockGetDriver.mockReturnValue({
        constructor: {name: 'AndroidDriver'},
      } as any);

      const result = await tool.execute({action: 'list'}, undefined);
      expect(result.content[0].text).toContain('abc123');
      expect(result.content[0].text).toContain('active');
      expect(result.content[0].text).toContain('ownership=owned');
    });
  });

  describe('action: select', () => {
    test('returns error when sessionId is missing', async () => {
      const tool = await getToolExecute();
      const result = await tool.execute({action: 'select'}, undefined);
      expect(result.content[0].text).toBe('sessionId is required for select action');
    });

    test('returns error when session is not found', async () => {
      const tool = await getToolExecute();
      mockSetActiveSession.mockReturnValue(false);

      const result = await tool.execute({action: 'select', sessionId: 'bad-id'}, undefined);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('bad-id');
      expect(result.content[0].text).toContain('not found');
    });

    test('returns success when session is activated', async () => {
      const tool = await getToolExecute();
      mockSetActiveSession.mockReturnValue(true);

      const result = await tool.execute({action: 'select', sessionId: 'abc123'}, undefined);
      expect(result.content[0].text).toContain('abc123');
      expect(result.content[0].text).toContain('now active');
    });
  });

  describe('action: delete', () => {
    test('deletes active session when no sessionId given', async () => {
      const tool = await getToolExecute();
      mockGetSessionOwnership.mockReturnValue('owned');
      mockSafeDeleteSession.mockResolvedValue(true as any);

      const result = await tool.execute({action: 'delete'}, undefined);
      expect(result.content[0].text).toContain('deleted successfully');
    });

    test('allows deleting an attached session when explicitly requested', async () => {
      const tool = await getToolExecute();
      mockSafeDeleteSession.mockResolvedValue(true as any);

      const result = await tool.execute({action: 'delete', sessionId: 'borrowed'}, undefined);

      expect(result.isError).toBeFalsy();
      expect(result.content[0].text).toContain('deleted successfully');
      expect(mockSafeDeleteSession).toHaveBeenCalledWith('borrowed');
    });

    test('reports not found when session does not exist', async () => {
      const tool = await getToolExecute();
      mockGetSessionOwnership.mockReturnValue('owned');
      mockSafeDeleteSession.mockResolvedValue(false as any);

      const result = await tool.execute({action: 'delete', sessionId: 'ghost'}, undefined);
      expect(result.content[0].text).toContain('ghost');
      expect(result.content[0].text).toContain('not found');
    });
  });

  describe('action: attach', () => {
    beforeEach(() => {
      mockListSessions.mockReturnValue([]);
    });

    test('returns error when remoteServerUrl is missing', async () => {
      const tool = await getToolExecute();

      const result = await tool.execute({action: 'attach', sessionId: 'borrowed'}, undefined);

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toBe('remoteServerUrl is required for attach action');
    });

    test('returns error when sessionId is missing', async () => {
      const tool = await getToolExecute();

      const result = await tool.execute({action: 'attach', remoteServerUrl: 'http://localhost:4723'}, undefined);

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toBe('sessionId is required for attach action');
    });

    test('redacts spaced credentials in attach failure tool response', async () => {
      const tool = await getToolExecute();
      mockFetch.mockResolvedValue({
        ok: false,
        status: 404,
      } as Response);

      const result = await tool.execute(
        {
          action: 'attach',
          remoteServerUrl: 'https://alice:demo pass@hub.test/wd/hub',
          sessionId: 'missing-session',
        },
        undefined,
      );

      expect(result.isError).toBe(true);
      const message = result.content[0].text;
      expect(message).toContain('https://[REDACTED]@hub.test/wd/hub');
      expect(message).not.toContain('alice');
      expect(message).not.toContain('demo pass');
      expect(message).not.toContain('demo%20pass');
    });

    test('fetches capabilities from server before creating client and makes one request when /appium/capabilities succeeds', async () => {
      const tool = await getToolExecute();
      mockListSessions.mockReturnValue([{sessionId: 'borrowed', isActive: true, ownership: 'attached'}] as any);
      mockFetch.mockResolvedValue({
        ok: true,
        json: async () => ({
          value: {
            capabilities: {
              platformName: 'Android',
              automationName: 'UiAutomator2',
            },
          },
        }),
      } as Response);

      const result = await tool.execute(
        {
          action: 'attach',
          remoteServerUrl: 'http://localhost:4723',
          sessionId: 'borrowed',
          capabilities: {
            platformName: 'iOS',
            deviceName: 'Caller Device',
            'appium:app': 'demo.apk',
          },
        },
        undefined,
      );

      expect(result.isError).toBeFalsy();
      expect(result.content[0].text).toContain('Attached to existing session');
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:4723/session/borrowed/appium/capabilities',
        expect.any(Object),
      );
      // Client created with merged caps — server wins over caller defaults
      expect(mockAttachToSession).toHaveBeenCalledWith(
        expect.objectContaining({
          capabilities: expect.objectContaining({platformName: 'Android'}),
        }),
      );
      expect(mockSetSession).toHaveBeenCalledWith(
        expect.anything(),
        'borrowed',
        {
          platformName: 'Android',
          'appium:automationName': 'UiAutomator2',
          'appium:deviceName': 'Caller Device',
          'appium:app': 'demo.apk',
        },
        'attached',
        expect.any(String),
      );
    });

    test('normalizes metadata fields before creating client so server values take precedence', async () => {
      const tool = await getToolExecute();
      let capturedCapabilities: Record<string, unknown> | undefined;
      mockAttachToSession.mockImplementationOnce(async (options) => {
        capturedCapabilities = {...(options.capabilities as Record<string, unknown>)};
        return {
          sessionId: 'attached-session-id',
          capabilities: capturedCapabilities,
        };
      });
      mockFetch.mockResolvedValue({
        ok: true,
        json: async () => ({
          value: {
            capabilities: {
              platformName: 'Android',
              'appium:automationName': 'UiAutomator2',
              deviceName: 'Pixel 9',
            },
          },
        }),
      } as Response);

      const result = await tool.execute(
        {
          action: 'attach',
          remoteServerUrl: 'http://localhost:4723',
          sessionId: 'borrowed',
          capabilities: {
            'appium:platformName': 'iOS',
            automationName: 'XCUITest',
            'appium:deviceName': 'iPhone 15',
            'appium:app': 'demo.apk',
          },
        },
        undefined,
      );

      expect(result.isError).toBeFalsy();
      expect(capturedCapabilities).toEqual({
        platformName: 'Android',
        'appium:automationName': 'UiAutomator2',
        'appium:deviceName': 'Pixel 9',
        'appium:app': 'demo.apk',
      });
    });

    test('encodes the session id as one URL path segment when fetching capabilities', async () => {
      const tool = await getToolExecute();
      mockFetch.mockImplementation(async (input) => {
        const url = input instanceof Request ? input.url : input.toString();
        if (url.includes('appium/capabilities')) {
          return {ok: false} as Response;
        }
        return {
          ok: true,
          json: async () => ({value: {platformName: 'Android'}}),
        } as Response;
      });

      await tool.execute(
        {
          action: 'attach',
          remoteServerUrl: 'http://localhost:4723/wd/hub',
          sessionId: 'borrowed/../../status?probe=true',
        },
        undefined,
      );

      const requestUrls = mockFetch.mock.calls.map(([input]) =>
        input instanceof Request ? input.url : input.toString(),
      );
      expect(requestUrls).toEqual([
        'http://localhost:4723/wd/hub/session/borrowed%2F..%2F..%2Fstatus%3Fprobe%3Dtrue/appium/capabilities',
        'http://localhost:4723/wd/hub/session/borrowed%2F..%2F..%2Fstatus%3Fprobe%3Dtrue',
      ]);
      expect(mockFetch.mock.calls.every(([, init]) => init?.redirect === 'error')).toBe(true);
    });

    test('falls back to deprecated session endpoint when W3C extension is unavailable', async () => {
      const tool = await getToolExecute();
      mockFetch.mockImplementation(async (input) => {
        const url = input instanceof Request ? input.url : input.toString();
        if (url.includes('appium/capabilities')) {
          return {ok: false} as Response;
        }
        return {
          ok: true,
          json: async () => ({
            value: {platformName: 'Android', automationName: 'UiAutomator2'},
          }),
        } as Response;
      });

      const result = await tool.execute(
        {
          action: 'attach',
          remoteServerUrl: 'http://localhost:4723',
          sessionId: 'borrowed',
          capabilities: {
            deviceName: 'Pixel 9 Pro XL',
            'appium:app': 'demo.apk',
          },
        },
        undefined,
      );

      expect(result.isError).toBeFalsy();
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(mockSetSession).toHaveBeenCalledWith(
        expect.anything(),
        'borrowed',
        {
          platformName: 'Android',
          'appium:automationName': 'UiAutomator2',
          'appium:deviceName': 'Pixel 9 Pro XL',
          'appium:app': 'demo.apk',
        },
        'attached',
        expect.any(String),
      );
    });

    test.each([
      {reason: 'empty capabilities', value: {capabilities: {}}},
      {reason: 'invalid nested capabilities', value: {capabilities: []}},
      {reason: 'a null caps wrapper', value: {caps: null}},
      {reason: 'an empty flat record', value: {}},
    ])('falls back to deprecated session endpoint when /appium/capabilities returns $reason', async ({value}) => {
      const tool = await getToolExecute();
      mockFetch
        .mockResolvedValueOnce(Response.json({value}))
        .mockResolvedValueOnce(Response.json({value: {platformName: 'Android', automationName: 'uiautomator2'}}));

      const result = await tool.execute(
        {
          action: 'attach',
          remoteServerUrl: 'http://127.0.0.1:4723',
          sessionId: 'borrowed',
        },
        undefined,
      );

      expect(result.isError).toBeFalsy();
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(mockSetSession).toHaveBeenCalledWith(
        expect.anything(),
        'borrowed',
        {
          platformName: 'Android',
          'appium:automationName': 'uiautomator2',
        },
        'attached',
        expect.any(String),
      );
    });

    test('returns error when /appium/capabilities returns empty capabilities and legacy endpoint fails', async () => {
      const tool = await getToolExecute();
      mockFetch
        .mockResolvedValueOnce(Response.json({value: {capabilities: {}}}))
        .mockResolvedValueOnce(new Response(null, {status: 405}));

      const result = await tool.execute(
        {
          action: 'attach',
          remoteServerUrl: 'http://127.0.0.1:4723',
          sessionId: 'borrowed',
        },
        undefined,
      );

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('Failed to fetch capabilities');
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(mockAttachToSession).not.toHaveBeenCalled();
    });

    test('returns error when both capability endpoints are unreachable', async () => {
      const tool = await getToolExecute();
      // mockFetch already returns ok: false for both endpoints by default

      const result = await tool.execute(
        {
          action: 'attach',
          remoteServerUrl: 'http://localhost:4723',
          sessionId: 'borrowed',
          capabilities: {platformName: 'Android'},
        },
        undefined,
      );

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('Failed to fetch capabilities');
      expect(result.content[0].text).toContain('borrowed');
      expect(mockAttachToSession).not.toHaveBeenCalled();
    });

    test('redacts remote URL credentials when capability discovery fails', async () => {
      const tool = await getToolExecute();

      const result = await tool.execute(
        {
          action: 'attach',
          remoteServerUrl: 'https://alice:secret@example.test/wd/hub',
          sessionId: 'borrowed',
        },
        undefined,
      );

      expect(result.content[0].text).toContain('https://[REDACTED]@example.test/wd/hub');
      expect(result.content[0].text).not.toContain('alice');
      expect(result.content[0].text).not.toContain('secret');
    });

    test('replaces an existing attached session without detaching it first', async () => {
      const tool = await getToolExecute();
      jest.mocked(getSessionInfo).mockReturnValue({ownership: 'attached'} as ReturnType<typeof getSessionInfo>);
      mockFetch.mockResolvedValue({
        ok: true,
        json: async () => ({value: {platformName: 'Android'}}),
      } as Response);

      const result = await tool.execute(
        {
          action: 'attach',
          remoteServerUrl: 'http://localhost:4723',
          sessionId: 'borrowed',
        },
        undefined,
      );

      expect(result.isError).toBeFalsy();
      expect(mockDetachSession).not.toHaveBeenCalled();
      expect(mockAttachToSession).toHaveBeenCalled();
      expect(mockSetSession).toHaveBeenCalled();
    });

    test('rejects attaching over an existing owned session', async () => {
      const tool = await getToolExecute();
      jest.mocked(getSessionInfo).mockReturnValue({ownership: 'owned'} as ReturnType<typeof getSessionInfo>);

      const result = await tool.execute(
        {
          action: 'attach',
          remoteServerUrl: 'http://localhost:4723',
          sessionId: 'owned-session',
        },
        undefined,
      );

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('action=select');
      expect(mockDetachSession).not.toHaveBeenCalled();
      expect(mockAttachToSession).not.toHaveBeenCalled();
    });
  });

  describe('action: detach', () => {
    test('rejects detaching an owned session', async () => {
      const tool = await getToolExecute();
      mockGetSessionOwnership.mockReturnValue('owned');

      const result = await tool.execute({action: 'detach', sessionId: 'owned-session'}, undefined);

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('action=delete');
      expect(mockDetachSession).not.toHaveBeenCalled();
    });

    test('detaches an attached session', async () => {
      const tool = await getToolExecute();
      mockGetSessionOwnership.mockReturnValue('attached');

      const result = await tool.execute({action: 'detach', sessionId: 'borrowed'}, undefined);

      expect(result.isError).toBeFalsy();
      expect(result.content[0].text).toContain('detached successfully');
      expect(mockDetachSession).toHaveBeenCalledWith('borrowed');
    });
  });

  describe('action: create', () => {
    test('returns error when platform is missing', async () => {
      const tool = await getToolExecute();
      const result = await tool.execute({action: 'create'}, undefined);
      expect(result.content[0].text).toBe('platform is required for create action');
    });

    test('returns error when capabilities JSON is invalid', async () => {
      const tool = await getToolExecute();

      const result = await tool.execute(
        {
          action: 'create',
          platform: 'android',
          capabilities: '{not valid json}',
        },
        undefined,
      );

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('Invalid capabilities JSON');
      expect(mockSetSession).not.toHaveBeenCalled();
    });

    test('redacts spaced credentials in create failure tool response', async () => {
      const tool = await getToolExecute();
      mockNewSession.mockRejectedValueOnce(new Error('driver rejected session creation'));

      const result = await tool.execute(
        {
          action: 'create',
          platform: 'general',
          remoteServerUrl: 'https://alice:demo pass@hub.test/wd/hub',
        },
        undefined,
      );

      expect(result.isError).toBe(true);
      const message = result.content[0].text;
      expect(message).toContain('remoteServerUrl="https://[REDACTED]@hub.test/wd/hub"');
      expect(message).not.toContain('alice');
      expect(message).not.toContain('demo pass');
      expect(message).not.toContain('demo%20pass');
    });
  });

  describe('capabilities parsing', () => {
    test('parses valid capabilities JSON string for attach', async () => {
      const tool = await getToolExecute();
      mockFetch.mockResolvedValue({
        ok: true,
        json: async () => ({value: {platformName: 'Android'}}),
      } as Response);

      const result = await tool.execute(
        {
          action: 'attach',
          remoteServerUrl: 'http://localhost:4723',
          sessionId: 'borrowed',
          capabilities: '{"platformName":"Android","appium:app":"demo.apk"}',
        },
        undefined,
      );

      expect(result.isError).toBeFalsy();
      expect(mockSetSession).toHaveBeenCalledWith(
        expect.anything(),
        'borrowed',
        expect.objectContaining({
          platformName: 'Android',
          'appium:app': 'demo.apk',
        }),
        'attached',
        expect.any(String),
      );
    });

    test('returns error on invalid JSON for attach before contacting server', async () => {
      const tool = await getToolExecute();

      const result = await tool.execute(
        {
          action: 'attach',
          remoteServerUrl: 'http://localhost:4723',
          sessionId: 'borrowed',
          capabilities: '{"platformName":',
        },
        undefined,
      );

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('Invalid capabilities JSON');
      expect(mockFetch).not.toHaveBeenCalled();
      expect(mockAttachToSession).not.toHaveBeenCalled();
    });
  });
});

// ── capability builder tests ──────────────────────────────────────────────────

describe('buildAndroidCapabilities', () => {
  test('includes udid for local server and removes empty values', () => {
    mockSelectedDevicePlatform = 'android';

    const caps = buildAndroidCapabilities({'appium:app': '/path/app.apk'}, {'appium:deviceName': ''}, false);
    expect(caps.platformName).toBe('Android');
    expect(caps['appium:app']).toBe('/path/app.apk');
    expect(caps['appium:udid']).toBe('device-udid');
    expect(caps).not.toHaveProperty('appium:deviceName');
  });

  test('does not override explicit appium:udid from capabilities', () => {
    mockSelectedDevicePlatform = 'android';

    const caps = buildAndroidCapabilities({}, {'appium:udid': 'explicit-udid'}, false);

    expect(caps['appium:udid']).toBe('explicit-udid');
  });

  test('does not override appium:udid from config capabilities', () => {
    mockSelectedDevicePlatform = 'android';

    const caps = buildAndroidCapabilities({'appium:udid': 'config-udid'}, undefined, false);

    expect(caps['appium:udid']).toBe('config-udid');
  });

  test('ignores selected iOS device for local server', () => {
    mockSelectedDevicePlatform = 'ios';

    const caps = buildAndroidCapabilities({}, undefined, false);

    expect(caps.platformName).toBe('Android');
    expect(caps).not.toHaveProperty('appium:udid');
  });

  test('does not include udid for remote server', () => {
    mockClearSelectedDevice.mockClear();
    const caps = buildAndroidCapabilities({}, undefined, true);
    expect(mockClearSelectedDevice).not.toHaveBeenCalled();
    expect(caps.platformName).toBe('Android');
    expect(caps).not.toHaveProperty('appium:udid');
  });

  test('keeps selected udid when custom capabilities supply an empty appium:udid', () => {
    mockSelectedDevicePlatform = 'android';
    const caps = buildAndroidCapabilities({}, {'appium:udid': ''}, false);
    expect(caps['appium:udid']).toBe('device-udid');
  });

  test('keeps config udid when custom capabilities supply an empty appium:udid', () => {
    mockSelectedDevicePlatform = 'android';
    expect(buildAndroidCapabilities({'appium:udid': 'config-udid'}, {'appium:udid': ''}, false)['appium:udid']).toBe(
      'config-udid',
    );
    expect(buildAndroidCapabilities({'appium:udid': 'config-udid'}, {'appium:udid': ''}, true)['appium:udid']).toBe(
      'config-udid',
    );
    expect(buildAndroidCapabilities({}, {'appium:udid': ''}, true)).not.toHaveProperty('appium:udid');
  });
});

describe('buildIOSCapabilities', () => {
  test('keeps selected udid when custom capabilities supply an empty appium:udid', async () => {
    mockSelectedDevicePlatform = 'ios';
    const caps = await buildIOSCapabilities({}, {'appium:udid': ''}, false);
    expect(caps['appium:udid']).toBe('device-udid');
    expect((await buildIOSCapabilities({}, {'appium:options': {udid: ''}}, false))['appium:udid']).toBe('device-udid');
  });

  test('keeps config udid when custom capabilities supply an empty appium:udid', async () => {
    mockSelectedDevicePlatform = 'ios';
    expect(
      (await buildIOSCapabilities({'appium:udid': 'config-udid'}, {'appium:udid': ''}, false))['appium:udid'],
    ).toBe('config-udid');
    expect(
      (await buildIOSCapabilities({'appium:options': {udid: 'grouped-udid'}}, {'appium:options': {udid: ''}}, false))[
        'appium:udid'
      ],
    ).toBe('grouped-udid');
    expect((await buildIOSCapabilities({'appium:udid': 'config-udid'}, {'appium:udid': ''}, true))['appium:udid']).toBe(
      'config-udid',
    );
    expect(await buildIOSCapabilities({}, {'appium:udid': ''}, true)).not.toHaveProperty('appium:udid');
  });

  test('uses selected device info for local simulator', async () => {
    mockSelectedDevicePlatform = 'ios';

    const caps = await buildIOSCapabilities({'custom:cap': 'value'}, {'appium:bundleId': 'com.example.app'}, false);
    expect(caps.platformName).toBe('iOS');
    expect(caps['appium:deviceName']).toBe('iPhone 12');
    expect(caps['appium:platformVersion']).toBe('17.0');
    expect(caps['appium:usePrebuiltWDA']).toBe(true);
    expect(caps['appium:wdaStartupRetries']).toBe(4);
    expect(caps['custom:cap']).toBe('value');
    expect(caps['appium:bundleId']).toBe('com.example.app');
  });

  test('does not override explicit appium:udid from capabilities', async () => {
    mockSelectedDevicePlatform = 'ios';

    const caps = await buildIOSCapabilities({}, {'appium:udid': 'explicit-udid'}, false);

    expect(caps['appium:udid']).toBe('explicit-udid');
  });

  test('ignores selected Android device for local server', async () => {
    mockSelectedDevicePlatform = 'android';

    const caps = await buildIOSCapabilities({}, undefined, false);

    expect(caps.platformName).toBe('iOS');
    expect(caps['appium:deviceName']).toBe('iPhone Simulator');
    expect(caps).not.toHaveProperty('appium:udid');
    expect(caps).not.toHaveProperty('appium:platformVersion');
    expect(caps).not.toHaveProperty('appium:usePrebuiltWDA');
  });

  test('falls back to defaults for remote server', async () => {
    const caps = await buildIOSCapabilities({}, undefined, true);
    expect(caps.platformName).toBe('iOS');
    expect(caps['appium:deviceName']).toBe('iPhone Simulator');
    expect(caps).not.toHaveProperty('appium:udid');
  });
});

describe('assignEmbeddedDriverPorts', () => {
  const ANDROID_CAPS = {
    platformName: 'Android',
    'appium:automationName': 'UiAutomator2',
  };

  test('auto-allocates Android systemPort and mjpegServerPort when unset', async () => {
    const {capabilities, allocatedPorts} = await assignEmbeddedDriverPorts('android', {...ANDROID_CAPS});

    expect(typeof capabilities['appium:systemPort']).toBe('number');
    expect(typeof capabilities['appium:mjpegServerPort']).toBe('number');
    expect(capabilities['appium:systemPort']).not.toBe(capabilities['appium:mjpegServerPort']);
    // Both reserved ports are reported so the caller can release them.
    expect(allocatedPorts).toEqual([capabilities['appium:systemPort'], capabilities['appium:mjpegServerPort']]);
    releaseReservedPorts(allocatedPorts);
  });

  test('auto-allocates iOS wdaLocalPort and mjpegServerPort when unset', async () => {
    const {capabilities, allocatedPorts} = await assignEmbeddedDriverPorts('ios', {
      platformName: 'iOS',
      'appium:automationName': 'XCUITest',
    });

    expect(typeof capabilities['appium:wdaLocalPort']).toBe('number');
    expect(typeof capabilities['appium:mjpegServerPort']).toBe('number');
    expect(capabilities['appium:wdaLocalPort']).not.toBe(capabilities['appium:mjpegServerPort']);
    releaseReservedPorts(allocatedPorts);
  });

  test('preserves caller-provided ports and only reserves the missing one', async () => {
    const {capabilities, allocatedPorts} = await assignEmbeddedDriverPorts('android', {
      ...ANDROID_CAPS,
      'appium:systemPort': 8200,
    });

    expect(capabilities['appium:systemPort']).toBe(8200);
    expect(typeof capabilities['appium:mjpegServerPort']).toBe('number');
    // Only the auto-filled port is reported as reserved; the caller's is not.
    expect(allocatedPorts).toEqual([capabilities['appium:mjpegServerPort']]);
    releaseReservedPorts(allocatedPorts);
  });

  test('gives distinct ports to concurrent embedded sessions', async () => {
    const [a, b] = await Promise.all([
      assignEmbeddedDriverPorts('android', {...ANDROID_CAPS}),
      assignEmbeddedDriverPorts('android', {...ANDROID_CAPS}),
    ]);

    expect(a.capabilities['appium:systemPort']).not.toBe(b.capabilities['appium:systemPort']);
    expect(a.capabilities['appium:mjpegServerPort']).not.toBe(b.capabilities['appium:mjpegServerPort']);
    releaseReservedPorts([...a.allocatedPorts, ...b.allocatedPorts]);
  });

  test('releasing the reservation lets the port be handed out again', async () => {
    const before = reservedPortCount();
    const {allocatedPorts} = await assignEmbeddedDriverPorts('android', {
      ...ANDROID_CAPS,
    });
    expect(reservedPortCount()).toBe(before + allocatedPorts.length);

    releaseReservedPorts(allocatedPorts);
    expect(reservedPortCount()).toBe(before);
  });

  test('skips iOS allocation when webDriverAgentUrl points at an external WDA', async () => {
    const before = reservedPortCount();
    const {capabilities, allocatedPorts} = await assignEmbeddedDriverPorts('ios', {
      platformName: 'iOS',
      'appium:automationName': 'XCUITest',
      'appium:webDriverAgentUrl': 'http://127.0.0.1:8123',
    });

    // No ports reserved, the external WDA at the URL owns its ports.
    expect(allocatedPorts).toEqual([]);
    expect(capabilities['appium:wdaLocalPort']).toBeUndefined();
    expect(capabilities['appium:mjpegServerPort']).toBeUndefined();
    expect(capabilities['appium:webDriverAgentUrl']).toBe('http://127.0.0.1:8123');
    expect(reservedPortCount()).toBe(before);
  });
});

// ── URL helpers ───────────────────────────────────────────────────────────────

describe('getPortFromUrl', () => {
  test.each([
    ['https://hub.browserstack.com/wd/hub', 443],
    ['http://localhost/wd/hub', 80],
    ['http://localhost:4723/wd/hub', 4723],
    ['https://example.com:8443/path', 8443],
  ])('%s → %i', (url, expected) => {
    expect(getPortFromUrl(new URL(url))).toBe(expected);
  });
});

const {createSession, resolveTarget} = await import('../../../session/create.js');
describe('resolveTarget', () => {
  test('returns error when local create platform mismatches select_device', () => {
    mockSelectedDevicePlatform = 'ios';

    expect(() => resolveTarget('android')).toThrow('platform=android does not match select_device (platform=ios).');
  });

  test('returns error for the reverse mismatch (android selected, ios create)', () => {
    mockSelectedDevicePlatform = 'android';

    expect(() => resolveTarget('ios')).toThrow('platform=ios does not match select_device (platform=android).');
  });

  test('allows remote create without matching select_device platform', () => {
    mockSelectedDevicePlatform = 'ios';

    expect(resolveTarget('android', 'http://localhost:4723').mode).toBe('remote');
  });

  test('allows matching local platform', () => {
    mockSelectedDevicePlatform = 'android';

    expect(resolveTarget('android').mode).toBe('embedded');
  });

  test('allows local create when select_device was not called', () => {
    mockSelectedDevicePlatform = null;

    expect(resolveTarget('android').mode).toBe('embedded');
  });
});

describe('createSession URL validation', () => {
  test.each([
    ['https://alice:demo pass@hub.test/wd/hub?debug=1', 'https://[REDACTED]@hub.test/wd/hub?debug=1'],
    ['not-a-url https://alice:secret@hub.test', '[REDACTED_URL]'],
  ])('omits credentials from the entire error for %s', async (remoteServerUrl, display) => {
    const result = createSession({platform: 'general', remoteServerUrl});
    await expect(result).rejects.toThrow(`Invalid remoteServerUrl: ${display}.`);
    await expect(result).rejects.not.toThrow(/alice|demo|secret/);
  });
});

describe('validateRemoteServerUrl', () => {
  test.each(['http://localhost:4723', 'https://example.com'])('accepts valid URL: %s', (url) =>
    expect(() => validateRemoteServerUrl(url)).not.toThrow(),
  );

  test.each([
    ['invalid-url', '[REDACTED_URL]'],
    ['not-a-url https://alice:secret@hub.test', '[REDACTED_URL]'],
    ['https://alice:demo pass@hub.test/wd/hub?debug=1', 'https://[REDACTED]@hub.test/wd/hub?debug=1'],
    ['ftp://example.com', 'ftp://example.com/'],
  ])('rejects invalid URL: %s', (url, expectedDisplay) =>
    expect(() => validateRemoteServerUrl(url)).toThrow(`Invalid remoteServerUrl: ${expectedDisplay}.`),
  );

  test('custom regex cannot allow a non-HTTP protocol', () => {
    expect(() => validateRemoteServerUrl('ftp://localhost:4723', '^.+//localhost:4723(/.*)?$')).toThrow(
      'Invalid remoteServerUrl: ftp://localhost:4723/.',
    );
  });

  test.each(['https://example.com/?target=other', 'https://example.com/#fragment'])(
    'rejects a URL with a query or fragment: %s',
    (url) => expect(() => validateRemoteServerUrl(url)).toThrow(`Invalid remoteServerUrl: ${url}.`),
  );

  test('redacts URL credentials in validation errors', () => {
    let caught: Error | undefined;
    try {
      validateRemoteServerUrl('ftp://alice:secret@example.com');
    } catch (error) {
      caught = error as Error;
    }
    expect(caught?.message).toBe('Invalid remoteServerUrl: ftp://[REDACTED]@example.com/.');
    expect(caught?.message).not.toContain('alice');
    expect(caught?.message).not.toContain('secret');
  });

  test('rejects URL not matching custom regex', () => {
    expect(() => validateRemoteServerUrl('http://localhost:5000', '^https?://localhost:4723(/.*)?$')).toThrow(
      'Invalid remoteServerUrl: http://localhost:5000/.',
    );
  });
});

describe('remote session settings defaults', () => {
  test.each([
    {'appium:maxTypingFrequency': 15},
    {'appium:options': {maxTypingFrequency: 15}},
    {'appium:settings': {maxTypingFrequency: 15}},
  ])('does not inject a competing frequency for %j', async (input) => {
    const caps = await buildIOSCapabilities({}, input, true);
    expect(caps).toMatchObject(input);
    expect(caps).not.toHaveProperty(['appium:settings[maxTypingFrequency]']);
    expect(caps['appium:settings[animationCoolOffTimeout]']).toBe(0.5);
  });

  test.each(['settings', 'appium:settings'])('promotes nested %s for remote Appium servers', async (prefix) => {
    const options = Object.freeze({[prefix]: {maxTypingFrequency: 15}, deviceName: 'Simulator'});
    const caps = await buildIOSCapabilities(
      {'appium:settings': {animationCoolOffTimeout: 2}},
      {'appium:options': options},
      true,
    );
    expect(caps['appium:options']).toEqual({deviceName: 'Simulator'});
    expect(caps['appium:settings']).toEqual({maxTypingFrequency: 15});
    expect(caps).not.toHaveProperty(['appium:settings[maxTypingFrequency]']);
    expect(caps['appium:settings[animationCoolOffTimeout]']).toBe(0.5);
  });

  test.each(['settings', 'appium:settings'])('promotes nested %s[key] over a top-level value', (prefix) => {
    const key = 'appium:settings[waitForIdleTimeout]';
    const caps = buildAndroidCapabilities(
      {[key]: 100},
      {'appium:options': {[`${prefix}[waitForIdleTimeout]`]: 500}},
      true,
    );
    expect(caps[key]).toBe(500);
    expect(caps['appium:options']).toEqual({});
  });

  test.each([
    {'appium:settings': {pageSourceExcludedAttributes: ''}},
    {'appium:options': {settings: {pageSourceExcludedAttributes: ''}}},
  ])('preserves an empty exclusion list in %j without a competing default', async (input) => {
    const caps = await buildIOSCapabilities({}, input, true);
    expect(caps['appium:settings']).toEqual({pageSourceExcludedAttributes: ''});
    expect(caps).not.toHaveProperty(['appium:settings[pageSourceExcludedAttributes]']);
  });

  test('preserves empty bracketed exclusions and nested overrides', async () => {
    const key = 'appium:settings[pageSourceExcludedAttributes]';
    expect((await buildIOSCapabilities({}, {[key]: ''}, true))[key]).toBe('');
    const options = Object.freeze({'settings[pageSourceExcludedAttributes]': ''});
    const caps = await buildIOSCapabilities({[key]: 'visible'}, {'appium:options': options}, true);
    expect(caps[key]).toBe('');
    expect(caps['appium:options']).toEqual({});
  });

  test.each(['', undefined])('keeps the remote typing fallback for %p', async (value) => {
    const key = 'appium:settings[maxTypingFrequency]';
    const caps = await buildIOSCapabilities({}, {'appium:maxTypingFrequency': value}, true);
    expect(caps[key]).toBe(30);
    expect((await buildIOSCapabilities({}, {'appium:options': {maxTypingFrequency: value}}, true))[key]).toBe(30);
    expect((await buildIOSCapabilities({}, {[key]: value}, true))[key]).toBe(30);
    expect(
      (await buildIOSCapabilities({}, {'appium:options': {'settings[maxTypingFrequency]': value}}, true))[key],
    ).toBe(30);
    expect((await buildIOSCapabilities({}, {'appium:settings': {maxTypingFrequency: value}}, true))[key]).toBe(30);
  });

  test('respects a configured Android settings map and keeps unrelated defaults', () => {
    const caps = buildAndroidCapabilities({'appium:settings': {waitForIdleTimeout: 500}}, undefined, true);
    expect(caps).not.toHaveProperty(['appium:settings[waitForIdleTimeout]']);
    expect(caps['appium:settings[waitForSelectorTimeout]']).toBe(0);
  });

  test('retains the fallback frequency unless explicitly configured', async () => {
    const key = 'appium:settings[maxTypingFrequency]';
    expect((await buildIOSCapabilities({}, undefined, true))[key]).toBe(30);
    expect((await buildIOSCapabilities({}, {[key]: 18}, true))[key]).toBe(18);
  });
});
