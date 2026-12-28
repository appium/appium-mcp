import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {access, chmod, mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {afterEach, describe, expect, test} from '@jest/globals';

import {
  readPersistedSession,
  readAllPersistedSessions,
  removePersistedSession,
  type PersistedSession,
  writePersistedSession,
} from '../persistence.js';

const originalPersistencePath = process.env.APPIUM_MCP_PERSIST_REMOTE_SESSIONS_PATH;
const tempDirs: string[] = [];

afterEach(async () => {
  if (originalPersistencePath === undefined) {
    delete process.env.APPIUM_MCP_PERSIST_REMOTE_SESSIONS_PATH;
  } else {
    process.env.APPIUM_MCP_PERSIST_REMOTE_SESSIONS_PATH = originalPersistencePath;
  }

  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, {recursive: true, force: true})));
});

describe('readAllPersistedSessions', () => {
  test('skips a legacy file when the canonical hashed file also exists', async () => {
    const dir = await createTempPersistenceDir();
    const sessionId = 'session-123';
    const staleLegacy = persistedSession(sessionId, 'http://stale.example');
    const canonical = persistedSession(sessionId, 'http://valid.example');

    await writeSessionFile(dir, `${sessionId}.json`, staleLegacy);
    await writeSessionFile(dir, hashedSessionFilename(sessionId), canonical);

    const sessions = await readAllPersistedSessions();

    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      sessionId,
      remoteServerUrl: 'http://valid.example',
    });

    await expectFileMissing(path.join(dir, `${sessionId}.json`));
    await expectCanonicalSession(dir, sessionId, 'http://valid.example');
  });

  test('removes a non-canonical duplicate when the canonical file also exists', async () => {
    const dir = await createTempPersistenceDir();
    const sessionId = 'session-456';
    const staleDuplicate = persistedSession(sessionId, 'http://stale.example');
    const canonical = persistedSession(sessionId, 'http://valid.example');

    await writeSessionFile(dir, 'duplicate-session.json', staleDuplicate);
    await writeSessionFile(dir, hashedSessionFilename(sessionId), canonical);

    const sessions = await readAllPersistedSessions();

    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      sessionId,
      remoteServerUrl: 'http://valid.example',
    });

    await expectFileMissing(path.join(dir, 'duplicate-session.json'));
    await expectCanonicalSession(dir, sessionId, 'http://valid.example');
  });

  test('coalesces non-canonical duplicates when no canonical file exists yet', async () => {
    const dir = await createTempPersistenceDir();
    const sessionId = 'session-789';

    await writeSessionFile(dir, `${sessionId}.json`, persistedSession(sessionId, 'http://legacy.example'));
    await writeSessionFile(dir, 'duplicate-session.json', persistedSession(sessionId, 'http://duplicate.example'));

    const sessions = await readAllPersistedSessions();

    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.sessionId).toBe(sessionId);
    expect(['http://legacy.example', 'http://duplicate.example']).toContain(sessions[0]?.remoteServerUrl);

    await expectFileMissing(path.join(dir, `${sessionId}.json`));
    await expectFileMissing(path.join(dir, 'duplicate-session.json'));
    const remoteServerUrl = sessions[0]?.remoteServerUrl;
    expect(remoteServerUrl).toBeDefined();
    if (remoteServerUrl === undefined) {
      throw new Error('Expected the migrated session to include a remote server URL');
    }
    await expectCanonicalSession(dir, sessionId, remoteServerUrl);
  });

  test('still migrates and returns a legacy file when no canonical file exists', async () => {
    const dir = await createTempPersistenceDir();
    const sessionId = 'legacy-session';
    const legacy = persistedSession(sessionId, 'http://legacy.example');

    await writeSessionFile(dir, `${sessionId}.json`, legacy);

    const sessions = await readAllPersistedSessions();

    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      sessionId,
      remoteServerUrl: 'http://legacy.example',
    });

    await expectFileMissing(path.join(dir, `${sessionId}.json`));
    await expectCanonicalSession(dir, sessionId, 'http://legacy.example');
  });

  test('writes the complete session with owner-only permissions on POSIX', async () => {
    const dir = await createTempPersistenceDir();
    const session = persistedSession('private-session', 'https://alice:secret@example.test');

    await writePersistedSession(session);

    await expectStoredSession(path.join(dir, hashedSessionFilename(session.sessionId)), session);
  });

  test('reads existing sessions and repairs permissive POSIX permissions', async () => {
    const dir = await createTempPersistenceDir();
    const session = persistedSession('existing-session', 'https://alice:secret@example.test');
    const filePath = path.join(dir, hashedSessionFilename(session.sessionId));
    await writeSessionFile(dir, hashedSessionFilename(session.sessionId), session);
    await chmod(filePath, 0o644);

    expect(await readAllPersistedSessions()).toEqual([session]);
    await expectStoredSession(filePath, session);
  });
});

async function expectStoredSession(file: string, session: PersistedSession) {
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(session);
  // Windows stat mode bits do not describe the file's access control list.
  if (process.platform !== 'win32') {
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  }
}

async function createTempPersistenceDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'appium-mcp-sessions-'));
  tempDirs.push(dir);
  process.env.APPIUM_MCP_PERSIST_REMOTE_SESSIONS_PATH = dir;
  return dir;
}

async function writeSessionFile(dir: string, name: string, session: PersistedSession): Promise<void> {
  await writeFile(path.join(dir, name), JSON.stringify(session, null, 2));
}

function persistedSession(sessionId: string, remoteServerUrl: string): PersistedSession {
  return {
    sessionId,
    remoteServerUrl,
    capabilities: {platformName: 'Android'},
    platform: 'Android',
    automationName: 'UiAutomator2',
    deviceName: 'Pixel',
    ownership: 'attached',
  };
}

function hashedSessionFilename(sessionId: string): string {
  return `${createHash('sha256').update(sessionId).digest('hex')}.json`;
}

async function expectFileExists(filePath: string): Promise<void> {
  await expect(access(filePath, constants.F_OK)).resolves.toBeUndefined();
}

async function expectFileMissing(filePath: string): Promise<void> {
  await expect(access(filePath, constants.F_OK)).rejects.toThrow();
}

async function expectCanonicalSession(dir: string, sessionId: string, remoteServerUrl: string): Promise<void> {
  const filePath = path.join(dir, hashedSessionFilename(sessionId));
  await expectFileExists(filePath);
  const raw = await readFile(filePath, 'utf8');
  expect(JSON.parse(raw)).toMatchObject({sessionId, remoteServerUrl});
}

test('a direct lookup leaves unrelated legacy files untouched and repairs POSIX permissions', async () => {
  const dir = await createTempPersistenceDir();
  const entry = persistedSession('selected', 'http://selected.example');
  await writePersistedSession(entry);
  const file = path.join(dir, hashedSessionFilename(entry.sessionId));
  await chmod(file, 0o644);
  await writeSessionFile(dir, 'older.json', persistedSession('older', 'http://older.example'));
  expect(await readPersistedSession(entry.sessionId)).toEqual(entry);
  await expectStoredSession(file, entry);
  await expectFileExists(path.join(dir, 'older.json'));
});

test('a lookup migrates a legacy record but never adopts a mismatched id', async () => {
  const dir = await createTempPersistenceDir();
  const entry = persistedSession('legacy', 'http://legacy.example');
  await writeSessionFile(dir, 'old-name.json', entry);
  expect(await readPersistedSession(entry.sessionId)).toEqual(entry);
  await expectCanonicalSession(dir, entry.sessionId, entry.remoteServerUrl);
  await writeSessionFile(dir, hashedSessionFilename('other'), entry);
  expect(await readPersistedSession('other')).toBeNull();
});

test('a removal issued while a write is pending leaves no session to restore', async () => {
  await createTempPersistenceDir();
  const entry = persistedSession('pending', 'http://old.example');
  await Promise.all([writePersistedSession(entry), removePersistedSession(entry.sessionId)]);
  expect(await readPersistedSession(entry.sessionId)).toBeNull();
});

test('an immediate lookup after removal cannot return the detached session', async () => {
  await createTempPersistenceDir();
  const entry = persistedSession('reused', 'http://old.example');
  const replacement = persistedSession(entry.sessionId, 'http://new.example');
  await writePersistedSession(entry);
  const [, detached, , attached] = await Promise.all([
    removePersistedSession(entry.sessionId),
    readPersistedSession(entry.sessionId),
    writePersistedSession(replacement),
    readPersistedSession(entry.sessionId),
  ]);
  expect(detached).toBeNull();
  expect(attached).toEqual(replacement);
  expect(await readAllPersistedSessions()).toEqual([replacement]);
});
