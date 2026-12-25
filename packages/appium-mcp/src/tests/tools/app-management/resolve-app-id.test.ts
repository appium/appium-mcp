import {beforeEach, describe, expect, jest, test} from '@jest/globals';

const rehydratedDriver = {isAndroid: true};

const mockResolveDriver = jest.fn<(sessionId?: string) => Promise<any>>();
const mockListAppsFromDevice = jest.fn<(...args: any[]) => Promise<{packageName: string; appName: string}[]>>();
jest.unstable_mockModule('../../../tools/tool-response', () => ({
  resolveDriver: mockResolveDriver,
  noActiveDriverSessionMessage: (sessionId?: string) =>
    `No active driver session${sessionId ? ` for session '${sessionId}'` : ''}.`,
}));

jest.unstable_mockModule('../../../drivers/remote/adapter.js', () => ({
  remoteAdapter: (driver: unknown) => ({
    isSimulator: () => false,
    listApps: (...args: [type?: 'User' | 'System']) => mockListAppsFromDevice(driver, ...args),
  }),
}));

const {resolveAppId} = await import('../../../tools/app-management/resolve-app-id.js');

beforeEach(() => {
  jest.clearAllMocks();

  mockListAppsFromDevice.mockResolvedValue([{packageName: 'com.example.calc', appName: 'Calculator'}]);
});

describe('resolveAppId on a persisted session', () => {
  test('rehydrates the session instead of failing on an empty driver cache', async () => {
    mockResolveDriver.mockResolvedValue({ok: true, driver: rehydratedDriver});

    await expect(resolveAppId('Calculator', 'persisted-1')).resolves.toBe('com.example.calc');

    expect(mockResolveDriver).toHaveBeenCalledWith('persisted-1');
    expect(mockListAppsFromDevice).toHaveBeenCalledWith(rehydratedDriver);
  });

  test('reports no active driver session when the session cannot be resolved', async () => {
    mockResolveDriver.mockResolvedValue({ok: false, result: {content: [], isError: true}});

    await expect(resolveAppId('Calculator', 'missing')).rejects.toThrow(/No active driver session/);
    expect(mockListAppsFromDevice).not.toHaveBeenCalled();
  });
});

describe('resolveAppId on a real iOS device', () => {
  beforeEach(() => {
    mockResolveDriver.mockResolvedValue({ok: true, driver: {isIOS: true}});
  });

  test('keeps the apps that were listed when only one app type fails', async () => {
    mockListAppsFromDevice
      .mockResolvedValueOnce([{packageName: 'com.example.calc', appName: 'Calculator'}])
      .mockRejectedValueOnce(new Error('System app list unavailable'));

    await expect(resolveAppId('Calculator', 'device-1')).resolves.toBe('com.example.calc');
  });

  test('reports the device failure instead of caching an empty app list', async () => {
    mockListAppsFromDevice.mockRejectedValue(new Error('Could not list applications on the device'));

    await expect(resolveAppId('Calculator', 'device-2')).rejects.toThrow(/Could not list applications/);

    mockListAppsFromDevice.mockResolvedValue([{packageName: 'com.example.calc', appName: 'Calculator'}]);
    await expect(resolveAppId('Calculator', 'device-2')).resolves.toBe('com.example.calc');
  });
});

test('rejects equally good matches independent of device listing order', async () => {
  const clients = {a: {isAndroid: true}, b: {isAndroid: true}};
  mockResolveDriver.mockImplementation(async (id) => ({ok: true, driver: clients[id as keyof typeof clients]}));
  const apps = [
    {packageName: 'org.example.notes', appName: 'Notes'},
    {packageName: 'org.example.notes.beta', appName: 'Notes Beta'},
  ];
  mockListAppsFromDevice
    .mockResolvedValue(apps)
    .mockResolvedValueOnce(apps)
    .mockResolvedValueOnce([...apps].reverse());
  await expect(resolveAppId('Note', 'a')).rejects.toThrow(/ambiguous.*id/i);
  await expect(resolveAppId('Note', 'b')).rejects.toThrow(/ambiguous.*id/i);
  await expect(resolveAppId('Notes', 'a')).resolves.toBe('org.example.notes');
});

test('a higher-ranked match replaces an earlier tie and repeated ids stay unambiguous', async () => {
  mockResolveDriver.mockResolvedValue({ok: true, driver: {isAndroid: true}});
  mockListAppsFromDevice.mockResolvedValue([
    {appName: 'Notebook', packageName: 'a'},
    {appName: 'Notes Pro', packageName: 'b'},
    {appName: 'Note', packageName: 'c'},
    {appName: 'Note', packageName: 'c'},
  ]);
  await expect(resolveAppId('Note', 'target')).resolves.toBe('c');
  await expect(resolveAppId('Note', 'target', 'exact')).resolves.toBe('c');
});

test('an exact lookup bypasses a partial iOS cache and requires both lists', async () => {
  mockResolveDriver.mockResolvedValue({ok: true, driver: {isIOS: true}});
  mockListAppsFromDevice
    .mockResolvedValueOnce([{appName: 'Notes', packageName: 'notes'}])
    .mockRejectedValueOnce(new Error('system unavailable'))
    .mockResolvedValueOnce([{appName: 'Notes', packageName: 'notes'}])
    .mockRejectedValueOnce(new Error('system unavailable'));
  await expect(resolveAppId('Notes', 'device')).resolves.toBe('notes');
  await expect(resolveAppId('Notes', 'device', 'exact')).rejects.toThrow('system unavailable');
});

test('a package suffix outranks a match earlier in the package', async () => {
  mockResolveDriver.mockResolvedValue({ok: true, driver: {isAndroid: true}});
  mockListAppsFromDevice.mockResolvedValue([
    {appName: 'Alpha', packageName: 'org.note.alpha'},
    {appName: 'Beta', packageName: 'org.example.notebook'},
  ]);
  await expect(resolveAppId('note', 'device')).resolves.toBe('org.example.notebook');
});
