import {afterEach, beforeEach, describe, expect, jest, test} from '@jest/globals';

const attachToSession = jest.fn<() => Promise<any>>();
const readPersistedSession = jest.fn<() => Promise<unknown>>(async () => null);
const removePersistedSession = jest.fn(async (_id: string) => {});
const writePersistedSession = jest.fn(async () => {});
jest.unstable_mockModule('webdriver', () => ({CommandRuntimeOptions: class {}, default: {attachToSession}}));
jest.unstable_mockModule('../persistence.js', () => ({
  readPersistedSession,
  removePersistedSession,
  writePersistedSession,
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

afterEach(async () => {
  if (getSessionInfo(sessionId)) {
    await detachSession(sessionId);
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

  test.each(['detach', 'delete', 'replace'])('a late reattach cannot undo a concurrent %s', async (action) => {
    const {safeDeleteSession} = await import('../session-store.js');
    const newer = {sessionId};
    attachToSession.mockImplementationOnce(async () => {
      if (action === 'replace') {
        await setSession(newer as never, sessionId, {}, 'attached', replacementUrl);
      } else if (action === 'detach') {
        await detachSession(sessionId);
      } else {
        await safeDeleteSession(sessionId);
      }
      return {sessionId};
    });
    const result = await attachSessionAction({sessionId, remoteServerUrl: originalUrl});
    expect(result.isError).toBe(true);
    expect(getSessionInfo(sessionId)?.driver).toBe(action === 'replace' ? newer : undefined);
  });
});

test.each([
  [originalUrl, true],
  [originalUrl + '/', true],
  [replacementUrl, false],
  [originalUrl + '/wd/hub', false],
])('ownership of a persisted session is scoped to its server when attaching to %s', async (remoteServerUrl, owned) => {
  readPersistedSession.mockResolvedValueOnce({sessionId, ownership: 'owned', remoteServerUrl: originalUrl});
  const deleteSession = jest.fn(async () => {});
  attachToSession.mockResolvedValue({sessionId, deleteSession});

  const result = await attachSessionAction({sessionId, remoteServerUrl});
  expect(result.isError).toBeFalsy();
  await safeDeleteAllSessions();
  expect(deleteSession).toHaveBeenCalledTimes(owned ? 1 : 0);
});

test('concurrent tool calls restore one shared driver for the same persisted id', async () => {
  const {resolveDriver} = await import('../tools/tool-response.js');
  await detachSession(sessionId);
  readPersistedSession.mockResolvedValueOnce({sessionId, ownership: 'attached', remoteServerUrl: originalUrl});
  const client = {sessionId, getTimeouts: jest.fn(async () => ({}))};
  attachToSession.mockResolvedValue(client);
  const results = await Promise.all([resolveDriver(sessionId), resolveDriver(sessionId)]);
  for (const result of results) {
    expect(result).toMatchObject({ok: true, driver: client});
  }
  expect(attachToSession).toHaveBeenCalledTimes(1);
  expect(client.getTimeouts).toHaveBeenCalledTimes(1);
});

test.each(['detach', 'delete'])('%s waits for persisted cleanup before reporting success', async (action) => {
  const {detachSessionAction} = await import('../tools/session/detach-session.js');
  const {deleteSessionAction} = await import('../tools/session/delete-session.js');
  let removed = false;
  removePersistedSession.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    removed = true;
  });
  const run = action === 'detach' ? detachSessionAction : deleteSessionAction;
  expect((await run(sessionId)).isError).toBeFalsy();
  expect(removed).toBe(true);
  expect(getSessionInfo(sessionId)).toBeNull();
});

test('a pending restore cannot revive a session after an intervening attach and detach', async () => {
  const {resolveDriver} = await import('../tools/tool-response.js');
  await detachSession(sessionId);
  readPersistedSession.mockResolvedValueOnce({sessionId, ownership: 'attached', remoteServerUrl: originalUrl});
  attachToSession.mockResolvedValue({
    sessionId,
    getTimeouts: async () => {
      await setSession(originalDriver, sessionId, {}, 'attached', replacementUrl);
      await detachSession(sessionId);
      return {};
    },
  });
  expect(await resolveDriver(sessionId)).toMatchObject({ok: false});
  expect(getSessionInfo(sessionId)).toBeNull();
});

test('a detach during the final persisted write does not return a removed driver', async () => {
  const {resolveDriver} = await import('../tools/tool-response.js');
  await detachSession(sessionId);
  readPersistedSession.mockResolvedValueOnce({sessionId, ownership: 'attached', remoteServerUrl: originalUrl});
  attachToSession.mockResolvedValue({sessionId, getTimeouts: async () => ({})});
  writePersistedSession.mockImplementationOnce(async () => {
    await detachSession(sessionId);
  });
  expect(await resolveDriver(sessionId)).toMatchObject({ok: false});
  expect(getSessionInfo(sessionId)).toBeNull();
});

test('failed liveness checks leave a newer attachment and its persistence intact', async () => {
  const {resolveDriver} = await import('../tools/tool-response.js');
  await detachSession(sessionId);
  removePersistedSession.mockClear();
  const replacement = {sessionId};
  readPersistedSession.mockResolvedValueOnce({sessionId, ownership: 'attached', remoteServerUrl: originalUrl});
  attachToSession.mockResolvedValue({
    sessionId,
    getTimeouts: async () => {
      await setSession(replacement as never, sessionId, {}, 'attached', replacementUrl);
      throw Object.assign(new Error('gone'), {error: 'invalid session id'});
    },
  });
  await resolveDriver(sessionId);
  expect(getSessionInfo(sessionId)?.driver).toBe(replacement);
  expect(removePersistedSession).not.toHaveBeenCalled();
});

test.each([
  new Error('ECONNREFUSED'),
  new Error('ETIMEDOUT'),
  {status: 500, error: 'unknown error'},
  {status: 401, error: 'unauthorized'},
  {status: 403, error: 'forbidden'},
  {status: 404, message: 'upstream mentioned invalid session id'},
])('preserves an owned session for retry after %p', async (failure) => {
  const {resolveDriver} = await import('../tools/tool-response.js');
  await detachSession(sessionId);
  removePersistedSession.mockClear();
  const entry = {sessionId, ownership: 'owned', remoteServerUrl: originalUrl};
  readPersistedSession.mockResolvedValueOnce(entry).mockResolvedValueOnce(entry);
  const client = {
    sessionId,
    getTimeouts: jest.fn<() => Promise<unknown>>().mockRejectedValueOnce(failure).mockResolvedValueOnce({}),
    deleteSession: async () => {},
  };
  attachToSession.mockResolvedValue(client);
  expect(await resolveDriver(sessionId)).toMatchObject({ok: false});
  expect(removePersistedSession).not.toHaveBeenCalled();
  expect(await resolveDriver(sessionId)).toMatchObject({ok: true, driver: client});
  expect(getSessionInfo(sessionId)?.ownership).toBe('owned');
  await safeDeleteAllSessions();
});

test.each(['throw', 'return'])('prunes an explicitly expired session (%s)', async (mode) => {
  const {resolveDriver} = await import('../tools/tool-response.js');
  await detachSession(sessionId);
  removePersistedSession.mockClear();
  readPersistedSession.mockResolvedValueOnce({sessionId, ownership: 'attached', remoteServerUrl: originalUrl});
  attachToSession.mockResolvedValue({
    sessionId,
    getTimeouts: async () => {
      if (mode === 'throw') {
        throw Object.assign(new Error('gone'), {name: 'invalid session id'});
      }
      return {value: {error: 'invalid session id', message: 'gone'}};
    },
  });
  expect(await resolveDriver(sessionId)).toMatchObject({ok: false});
  expect(removePersistedSession).toHaveBeenCalledWith(sessionId);
});

test.each(['throw', 'return', 'wrapped'])('deleting an expired remote session cleans up once (%s)', async (mode) => {
  const {deleteSessionAction} = await import('../tools/session/delete-session.js');
  const failure = {error: 'invalid session id', message: 'gone'};
  const driver = {
    deleteSession: async () => {
      if (mode === 'throw') {
        throw Object.assign(new Error('gone'), {name: failure.error});
      }
      return mode === 'wrapped' ? {value: failure} : failure;
    },
  };
  await setSession(driver as never, sessionId, {}, 'owned', originalUrl);
  expect((await deleteSessionAction(sessionId)).isError).toBeFalsy();
  expect(getSessionInfo(sessionId)).toBeNull();
  expect(removePersistedSession).toHaveBeenCalledTimes(1);
  expect(removePersistedSession).toHaveBeenCalledWith(sessionId);
});

test.each(['ECONNREFUSED', 'unauthorized', 'unknown error', 'unknown command'])(
  'failed deletion retains the session and releases the lock (%s)',
  async (code) => {
    const {deleteSessionAction} = await import('../tools/session/delete-session.js');
    const driver = {
      deleteSession: async () => {
        if (code === 'ECONNREFUSED') {
          throw new Error(code);
        }
        return {value: {error: code, message: 'invalid session id'}};
      },
    };
    await setSession(driver as never, sessionId, {}, 'attached', originalUrl);
    expect((await deleteSessionAction(sessionId)).isError).toBe(true);
    expect(getSessionInfo(sessionId)).toMatchObject({driver, ownership: 'attached', isDeletingSession: false});
    expect(removePersistedSession).not.toHaveBeenCalled();
  },
);

test('an expired delete response cannot remove a replacement session', async () => {
  const {deleteSessionAction} = await import('../tools/session/delete-session.js');
  const driver = {
    deleteSession: async () => {
      await setSession(originalDriver, sessionId, {}, 'attached', replacementUrl);
      return {error: 'invalid session id'};
    },
  };
  await setSession(driver as never, sessionId, {}, 'owned', originalUrl);
  expect((await deleteSessionAction(sessionId)).isError).toBeFalsy();
  expect(getSessionInfo(sessionId)?.driver).toBe(originalDriver);
  expect(removePersistedSession).not.toHaveBeenCalled();
});
