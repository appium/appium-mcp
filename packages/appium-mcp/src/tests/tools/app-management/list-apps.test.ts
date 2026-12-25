import {access, readFile} from 'node:fs/promises';

import {beforeEach, describe, expect, jest, test} from '@jest/globals';

const mockRunSimctl = jest.fn<(...args: any[]) => Promise<{stdout: string} | undefined>>();
const mockExec = jest.fn<(...args: any[]) => Promise<{stdout: string}>>();
const mockTextResult = jest.fn();

jest.unstable_mockModule('../../../drivers/identity', () => ({
  getPlatformName: jest.fn(() => 'iOS'),
  isRemoteDriverSession: jest.fn(() => false),
  isAndroidUiautomator2DriverSession: jest.fn(() => false),
  isXCUITestDriverSession: jest.fn(() => true),
  PLATFORM: {ios: 'iOS', android: 'Android'},
}));

jest.unstable_mockModule('../../../session-store', () => ({
  getPlatformName: jest.fn(() => 'iOS'),
  PLATFORM: {ios: 'iOS', android: 'Android'},
}));

jest.unstable_mockModule('../../../tools/tool-response', () => ({
  resolveDriver: jest.fn(),
  noActiveDriverSessionMessage: jest.fn(),
  textResult: mockTextResult,
  errorResult: jest.fn(),
  toolErrorMessage: jest.fn(),
}));

jest.unstable_mockModule('../../../ui/mcp-ui-utils', () => ({
  createUIResource: jest.fn(),
  createAppListUI: jest.fn(),
  addUIResourceToResponse: jest.fn(),
}));

jest.unstable_mockModule('teen_process', () => ({exec: mockExec}));

const {list, listAppsFromDevice} = await import('../../../tools/app-management/list-apps.js');
const {resolveAppId} = await import('../../../tools/app-management/resolve-app-id.js');

describe('listAppsFromDevice', () => {
  const driver = {
    mobileSimctl: mockRunSimctl,
    caps: {udid: 'simulator-udid'},
    isSimulator: jest.fn(() => true),
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('converts the plist returned by simctl and removes the temporary file', async () => {
    const plist = '<?xml version="1.0"?><plist><dict/></plist>';
    let temporaryPlistPath: string | undefined;

    mockRunSimctl.mockResolvedValue({stdout: plist});
    mockExec.mockImplementation(async (_command, args) => {
      temporaryPlistPath = String(args.at(-1));
      expect(await readFile(temporaryPlistPath, 'utf8')).toBe(plist);
      return {
        stdout: JSON.stringify({
          'com.example.app': {ApplicationType: 'User', CFBundleDisplayName: 'Example'},
        }),
      };
    });

    await expect(listAppsFromDevice(driver as never)).resolves.toEqual([
      {packageName: 'com.example.app', appName: 'Example'},
    ]);

    expect(mockRunSimctl).toHaveBeenCalledWith('listapps', [], 5000);
    expect(mockExec).toHaveBeenCalledWith(
      'plutil',
      ['-convert', 'json', '-o', '-', '--', expect.stringMatching(/listapps\.plist$/)],
      {timeout: 5000},
    );
    expect(temporaryPlistPath).toBeDefined();
    if (!temporaryPlistPath) {
      throw new Error('plutil was not called with a temporary plist path');
    }
    await expect(access(temporaryPlistPath)).rejects.toThrow();
  });

  describe('with User and System apps installed', () => {
    beforeEach(() => {
      mockRunSimctl.mockResolvedValue({stdout: '<plist/>'});
      mockExec.mockResolvedValue({
        stdout: JSON.stringify({
          'com.example.app': {ApplicationType: 'User', CFBundleDisplayName: 'Example'},
          'com.apple.Preferences': {ApplicationType: 'System', CFBundleDisplayName: 'Settings'},
        }),
      });
    });

    test('keeps only the requested ApplicationType', async () => {
      await expect(listAppsFromDevice(driver as never, 'User')).resolves.toEqual([
        {packageName: 'com.example.app', appName: 'Example'},
      ]);
      await expect(listAppsFromDevice(driver as never, 'System')).resolves.toEqual([
        {packageName: 'com.apple.Preferences', appName: 'Settings'},
      ]);
    });

    test('action=list returns User apps by default', async () => {
      await list(driver as never);
      expect(mockTextResult).toHaveBeenCalledWith(expect.stringContaining('com.example.app'));
      expect(mockTextResult).not.toHaveBeenCalledWith(expect.stringContaining('com.apple.Preferences'));
    });

    test.each(['fuzzy', 'exact'] as const)(
      'finds a System app by %s name lookup with a single listapps call',
      async (match) => {
        await expect(resolveAppId('Settings', {...driver} as never, match)).resolves.toBe('com.apple.Preferences');
        expect(mockRunSimctl).toHaveBeenCalledTimes(1);
        expect(mockExec).toHaveBeenCalledTimes(1);
      },
    );
  });
});
