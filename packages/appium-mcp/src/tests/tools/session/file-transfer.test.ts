import {describe, test, expect, jest, beforeEach} from '@jest/globals';

import type {DriverAdapter} from '../../../drivers/types.js';

jest.unstable_mockModule('../../../persistence', () => ({
  isSessionPersistenceEnabled: jest.fn(() => false),
  readPersistedSession: jest.fn(async () => null),
  removePersistedSession: jest.fn(async () => {}),
  writePersistedSession: jest.fn(async () => {}),
}));
jest.unstable_mockModule('../../../session-store', () => ({
  listPersistedSessions: jest.fn(() => []),
  removePersistedSession: jest.fn(),
  restoreSessionOnce: jest.fn(async () => {}),
  setSession: jest.fn(),
  getDriver: jest.fn(),
  getPlatformName: jest.fn(),
  PLATFORM: {ios: 'iOS', android: 'Android'},
}));

const commands = {
  execute: jest.fn<DriverAdapter['execute']>(),
};
jest.unstable_mockModule('../../../drivers/adapter.js', () => ({adapterFor: () => commands}));

jest.unstable_mockModule('../../../logger', () => ({
  log: {debug: () => {}, info: () => {}, warn: () => {}, error: () => {}},
}));

const {getDriver, getPlatformName, PLATFORM} = await import('../../../session-store.js');
const {execute} = commands;

const mockGetDriver = getDriver as jest.MockedFunction<typeof getDriver>;
const mockGetPlatformName = getPlatformName as jest.MockedFunction<typeof getPlatformName>;
const mockExecute = execute as jest.MockedFunction<typeof execute>;

describe('appium_mobile_file', () => {
  const mockServer = {addTool: jest.fn()} as any;

  beforeEach(() => {
    (mockServer.addTool as jest.MockedFunction<any>).mockClear();
    mockExecute.mockReset();
  });

  async function registerTool() {
    const {default: fileTransfer} = await import('../../../tools/session/file-transfer.js');
    fileTransfer(mockServer);
    return (mockServer.addTool as jest.MockedFunction<any>).mock.calls.at(-1)?.[0];
  }

  test('returns error when no driver is active', async () => {
    const tool = await registerTool();
    mockGetDriver.mockReturnValue(null as any);

    const result = await tool.execute({action: 'push', remotePath: '/sdcard/x.txt', payloadBase64: 'YQ=='}, undefined);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe(
      'No active driver session. Use appium_session_management (action=create or action=attach), or pass a valid sessionId.',
    );
  });

  test('returns error with sessionId when no driver is active for that session', async () => {
    const tool = await registerTool();
    mockGetDriver.mockReturnValue(null);

    const result = await tool.execute(
      {
        action: 'push',
        remotePath: '/sdcard/x.txt',
        payloadBase64: 'YQ==',
        sessionId: 'session-123',
      },
      undefined,
    );

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe(
      "No active driver session for session 'session-123'. Use appium_session_management (action=create or action=attach), or pass a valid sessionId.",
    );
  });

  test('push: Android uses remotePath and payload', async () => {
    const tool = await registerTool();
    mockGetDriver.mockReturnValue({} as any);
    mockGetPlatformName.mockReturnValue(PLATFORM.android);
    mockExecute.mockResolvedValue(undefined);

    await tool.execute(
      {
        action: 'push',
        remotePath: '/data/local/tmp/a.txt',
        payloadBase64: 'SGVsbG8=',
      },
      undefined,
    );

    expect(mockExecute).toHaveBeenCalledWith('mobile: pushFile', {
      remotePath: '/data/local/tmp/a.txt',
      payload: 'SGVsbG8=',
    });
  });

  test('push: iOS uses remotePath and payload', async () => {
    const tool = await registerTool();
    mockGetDriver.mockReturnValue({} as any);
    mockGetPlatformName.mockReturnValue(PLATFORM.ios);
    mockExecute.mockResolvedValue(undefined);

    await tool.execute(
      {
        action: 'push',
        remotePath: '@com.example.app:documents/x.txt',
        payloadBase64: 'QQ==',
      },
      undefined,
    );

    expect(mockExecute).toHaveBeenCalledWith('mobile: pushFile', {
      remotePath: '@com.example.app:documents/x.txt',
      payload: 'QQ==',
    });
  });

  test('pull: Android uses remotePath', async () => {
    const tool = await registerTool();
    mockGetDriver.mockReturnValue({} as any);
    mockGetPlatformName.mockReturnValue(PLATFORM.android);
    mockExecute.mockResolvedValue('YmJiYg==');

    const result = await tool.execute({action: 'pull', remotePath: '/sdcard/Download/out.bin'}, undefined);

    expect(mockExecute).toHaveBeenCalledWith('mobile: pullFile', {
      remotePath: '/sdcard/Download/out.bin',
    });
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.contentBase64).toBe('YmJiYg==');
    expect(parsed.platform).toBe('Android');
  });

  test('push: a non-Android/iOS session still calls the driver', async () => {
    const tool = await registerTool();
    mockGetDriver.mockReturnValue({} as any);
    mockGetPlatformName.mockReturnValue('Windows');
    mockExecute.mockResolvedValue(undefined);

    const result = await tool.execute(
      {
        action: 'push',
        remotePath: 'C:\\temp\\a.txt',
        payloadBase64: 'QQ==',
      },
      undefined,
    );

    expect(result.isError).toBeUndefined();
    expect(mockExecute).toHaveBeenCalledWith('mobile: pushFile', {
      remotePath: 'C:\\temp\\a.txt',
      payload: 'QQ==',
    });
  });

  test('pull: iOS uses remotePath', async () => {
    const tool = await registerTool();
    mockGetDriver.mockReturnValue({} as any);
    mockGetPlatformName.mockReturnValue(PLATFORM.ios);
    mockExecute.mockResolvedValue('eHh4');

    const result = await tool.execute({action: 'pull', remotePath: '@com.app:documents/f.txt'}, undefined);

    expect(mockExecute).toHaveBeenCalledWith('mobile: pullFile', {
      remotePath: '@com.app:documents/f.txt',
    });
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.contentBase64).toBe('eHh4');
    expect(parsed.platform).toBe('iOS');
  });
});
