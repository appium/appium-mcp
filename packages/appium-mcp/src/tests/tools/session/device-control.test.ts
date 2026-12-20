import {beforeEach, describe, expect, jest, test} from '@jest/globals';
const mockExecute = jest.fn<(...args: any[]) => Promise<void>>();

jest.unstable_mockModule('../../../persistence.js', () => ({
  readAllPersistedSessions: jest.fn(async () => []),
  removePersistedSession: jest.fn(async () => {}),
}));

jest.unstable_mockModule('../../../session-store.js', () => ({
  getDriver: jest.fn(),
  setSession: jest.fn(),
  getPlatformName: jest.fn(),
  PLATFORM: {ios: 'iOS', android: 'Android'},
}));

jest.unstable_mockModule('../../../logger.js', () => ({
  default: {debug: () => {}, info: () => {}, warn: () => {}, error: () => {}},
}));

const {getDriver, getPlatformName, PLATFORM} = await import('../../../session-store.js');

const mockGetDriver = getDriver as jest.MockedFunction<typeof getDriver>;
const mockGetPlatformName = getPlatformName as jest.MockedFunction<typeof getPlatformName>;

const mockServer = {addTool: jest.fn()} as any;

async function getToolExecute() {
  const {default: mobileDeviceControl} = await import('../../../tools/session/device-control.js');
  mobileDeviceControl(mockServer);
  return (mockServer.addTool as jest.MockedFunction<any>).mock.calls.at(-1)?.[0];
}

function textFromResult(result: {content: Array<{type: string; text?: string}>}): string | undefined {
  const block = result.content[0];
  return block && 'text' in block ? block.text : undefined;
}

describe('appium_mobile_device_control shake', () => {
  beforeEach(() => {
    mockGetDriver.mockReset();
    mockGetPlatformName.mockReset();
    mockExecute.mockReset();
  });

  test('remote iOS sessions use mobile: shake', async () => {
    const driver = {executeScript: mockExecute, sessionId: 'remote-ios'};
    mockGetDriver.mockReturnValue(driver as any);
    mockGetPlatformName.mockReturnValue(PLATFORM.ios);

    const tool = await getToolExecute();
    const result = await tool.execute({action: 'shake'}, undefined);

    expect(result.isError).toBeFalsy();
    expect(textFromResult(result)).toBe('Shake action performed.');
    expect(mockExecute).toHaveBeenCalledWith('mobile: shake', [{}]);
  });

  test('embedded XCUITest sessions call mobileShake', async () => {
    const mobileShake = jest.fn(async () => {});
    class XCUITestDriver {
      mobileShake = mobileShake;
    }
    const driver = new XCUITestDriver();
    mockGetDriver.mockReturnValue(driver as any);
    mockGetPlatformName.mockReturnValue(PLATFORM.ios);

    const tool = await getToolExecute();
    const result = await tool.execute({action: 'shake'}, undefined);

    expect(result.isError).toBeFalsy();
    expect(mobileShake).toHaveBeenCalledTimes(1);
    expect(mockExecute).not.toHaveBeenCalled();
  });

  test('non-iOS platforms return a platform mismatch', async () => {
    mockGetDriver.mockReturnValue({sessionId: 'remote-android'} as any);
    mockGetPlatformName.mockReturnValue(PLATFORM.android);

    const tool = await getToolExecute();
    const result = await tool.execute({action: 'shake'}, undefined);

    expect(result.isError).toBe(true);
    expect(textFromResult(result)).toBe("action=shake is iOS-only. Current session platform is 'Android'.");
    expect(mockExecute).not.toHaveBeenCalled();
  });
});
