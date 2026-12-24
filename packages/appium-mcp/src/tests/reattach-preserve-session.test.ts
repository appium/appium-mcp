import {afterEach, beforeEach, describe, expect, jest, test} from '@jest/globals';

const attachToSession = jest.fn<() => Promise<any>>();
const readAllPersistedSessions = jest.fn<() => Promise<unknown[]>>(async () => []);
const removePersistedSession = jest.fn(async () => {});
jest.unstable_mockModule('webdriver', () => ({default: {attachToSession}}));
jest.unstable_mockModule('../persistence.js', () => ({
  readAllPersistedSessions,
  removePersistedSession,
  writePersistedSession: async () => {},
}));

const {attachSessionAction} = await import('../tools/session/attach-session.js');
const {setSession, getSessionInfo, detachSession, safeDeleteAllSessions} = await import('../session-store.js');
const sessionId = 'reattach-test';
const originalUrl = 'http://localhost:4723';
const replacementUrl = 'http://localhost:4725';
let originalDriver: any;
let fetchMock: jest.SpiedFunction<typeof fetch>;
let originalInfo: ReturnType<typeof getSessionInfo>;

beforeEach(async () => {
  originalDriver = {sessionId, deleteSession: jest.fn(async () => {})};
  await setSession(originalDriver, sessionId, {platformName: 'Android'}, 'attached', originalUrl);
  originalInfo = getSessionInfo(sessionId);
  removePersistedSession.mockClear();
  attachToSession.mockReset();
  attachToSession.mockResolvedValue({sessionId});
  fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: true,
    json: async () => ({value: {platformName: 'Android'}}),
  } as Response);
});

afterEach(() => {
  if (getSessionInfo(sessionId)) {
    detachSession(sessionId);
  }
  fetchMock.mockRestore();
});

describe('reattaching an existing session', () => {
  test.each(['invalid URL', 'capabilities unavailable', 'client attachment failed'])(
    'retains the original registry and persisted entry after %s',
    async (failure) => {
      if (failure === 'capabilities unavailable') {
        fetchMock.mockResolvedValue({ok: false} as Response);
      } else if (failure === 'client attachment failed') {
        attachToSession.mockRejectedValue(new Error('attachment failed'));
      }

      const result = await attachSessionAction({
        sessionId,
        remoteServerUrl: failure === 'invalid URL' ? 'invalid-url' : replacementUrl,
      });

      expect(result.isError).toBe(true);
      expect(getSessionInfo(sessionId)).toBe(originalInfo);
      expect(removePersistedSession).not.toHaveBeenCalled();
      expect(originalDriver.deleteSession).not.toHaveBeenCalled();
    },
  );

  test('replaces the driver after attachment succeeds without scheduling a persisted-file deletion', async () => {
    const replacement = {sessionId};
    attachToSession.mockResolvedValue(replacement);
    const result = await attachSessionAction({sessionId, remoteServerUrl: replacementUrl});

    expect(result.isError).toBeFalsy();
    expect(getSessionInfo(sessionId)).toMatchObject({driver: replacement, remoteServerUrl: replacementUrl});
    expect(removePersistedSession).not.toHaveBeenCalled();
    expect(originalDriver.deleteSession).not.toHaveBeenCalled();
  });
});

test.each([
  [originalUrl, true],
  [originalUrl + '/', true],
  [replacementUrl, false],
  [originalUrl + '/wd/hub', false],
])('ownership of a persisted session is scoped to its server when attaching to %s', async (remoteServerUrl, owned) => {
  readAllPersistedSessions.mockResolvedValueOnce([{sessionId, ownership: 'owned', remoteServerUrl: originalUrl}]);
  const deleteSession = jest.fn(async () => {});
  attachToSession.mockResolvedValue({sessionId, deleteSession});

  const result = await attachSessionAction({sessionId, remoteServerUrl});
  expect(result.isError).toBeFalsy();
  await safeDeleteAllSessions();
  expect(deleteSession).toHaveBeenCalledTimes(owned ? 1 : 0);
});

test('concurrent tool calls restore one shared driver for the same persisted id', async () => {
  const {resolveDriver} = await import('../tools/tool-response.js');
  detachSession(sessionId);
  readAllPersistedSessions.mockResolvedValueOnce([{sessionId, ownership: 'attached', remoteServerUrl: originalUrl}]);
  const client = {sessionId, getTimeouts: jest.fn(async () => ({}))};
  attachToSession.mockResolvedValue(client);
  const results = await Promise.all([resolveDriver(sessionId), resolveDriver(sessionId)]);
  for (const result of results) {
    expect(result).toMatchObject({ok: true, driver: client});
  }
  expect(attachToSession).toHaveBeenCalledTimes(1);
  expect(client.getTimeouts).toHaveBeenCalledTimes(1);
});

test('failed liveness checks leave a newer attachment and its persistence intact', async () => {
  const {resolveDriver} = await import('../tools/tool-response.js');
  detachSession(sessionId);
  removePersistedSession.mockClear();
  const replacement = {sessionId};
  readAllPersistedSessions.mockResolvedValueOnce([{sessionId, ownership: 'attached', remoteServerUrl: originalUrl}]);
  attachToSession.mockResolvedValue({
    sessionId,
    getTimeouts: async () => {
      await setSession(replacement as never, sessionId, {}, 'attached', replacementUrl);
      throw new Error('old connection closed');
    },
  });
  await resolveDriver(sessionId);
  expect(getSessionInfo(sessionId)?.driver).toBe(replacement);
  expect(removePersistedSession).not.toHaveBeenCalled();
});
