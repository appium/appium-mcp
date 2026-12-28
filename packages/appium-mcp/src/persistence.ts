import {createHash, randomBytes} from 'node:crypto';
import {chmod, lstat, writeFile} from 'node:fs/promises';
import path from 'node:path';

import {fs} from '@appium/support';

import {log} from './logger.js';
import type {SessionCapabilities, SessionOwnership} from './session/types.js';
import {resolveAppiumMcpSessionsDir} from './utils/paths.js';

const PRIVATE_FILE_MODE = 0o600;

// A legacy lookup can migrate any record in the directory. Order store access
// in this process, without holding a lock across remote driver commands.
const pending = new Map<string, Promise<void>>();

async function inStore<T>(dir: string, operation: () => Promise<T>): Promise<T> {
  const previous = pending.get(dir);
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  pending.set(dir, promise);
  try {
    await previous;
    return await operation();
  } finally {
    release();
    if (pending.get(dir) === promise) {
      pending.delete(dir);
    }
  }
}

/**
 * On-disk representation of a remote Appium session.
 *
 * Persistence allows MCP processes that get recycled by their host (for
 * example, stdio hosts that respawn the server between tool calls) to
 * reattach to the underlying session without losing it.
 *
 * Only sessions that have a `remoteServerUrl` are eligible; local/embedded
 * sessions cannot be rehydrated because their driver instance dies with the
 * process.
 */
export interface PersistedSession {
  sessionId: string;
  remoteServerUrl: string;
  capabilities: SessionCapabilities;
  platform: string | null;
  automationName: string | null;
  deviceName: string | null;
  ownership: SessionOwnership;
}

/**
 * Return the directory where persisted sessions live, or `null` when the
 * feature is disabled.
 *
 * Configured by the `APPIUM_MCP_PERSIST_REMOTE_SESSIONS_PATH` environment
 * variable: set the variable to a path to opt in. When unset, persistence is
 * dormant and no files are read or written.
 */
export function getPersistenceDir(): string | null {
  return resolveAppiumMcpSessionsDir();
}

/**
 * Convenience boolean for callers that only need to know whether the feature
 * is enabled; the actual path lookup is done by `getPersistenceDir`.
 */
export function isSessionPersistenceEnabled(): boolean {
  return getPersistenceDir() !== null;
}

async function readSessionFile(filePath: string) {
  if (!(await lstat(filePath)).isFile()) {
    log.warn(`Skipping persisted session file ${path.basename(filePath)}: not a regular file`);
    return null;
  }
  await chmod(filePath, PRIVATE_FILE_MODE);
  const raw = await fs.readFile(filePath, 'utf8');
  return {raw, entry: JSON.parse(raw) as PersistedSession};
}

export async function readPersistedSession(sessionId: string): Promise<PersistedSession | null> {
  const dir = getPersistenceDir();
  return dir ? inStore(dir, () => readSession(sessionId, dir)) : null;
}

async function readSession(sessionId: string, dir: string) {
  const filePath = sessionFilePath(sessionId, dir);
  try {
    const entry = (await readSessionFile(filePath))?.entry;
    return entry?.sessionId === sessionId ? entry : null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      log.warn(`Skipping persisted session file ${path.basename(filePath)}: ${(err as Error).message}`);
      return null;
    }
    // Older stores may use arbitrary filenames. Keep their migration and
    // duplicate handling off the common path for an existing hashed record.
    return (await readSessions(dir)).find((entry) => entry.sessionId === sessionId) ?? null;
  }
}

/**
 * Read every persisted session from the on-disk directory.
 *
 * Returns an empty list when the feature is disabled, when the directory
 * does not exist, or when reads fail. Files that fail to parse are silently
 * skipped (logged at warn level) so a single corrupt file cannot wedge the
 * whole feature.
 */
export async function readAllPersistedSessions(): Promise<PersistedSession[]> {
  const dir = getPersistenceDir();
  return dir ? inStore(dir, () => readSessions(dir)) : [];
}

async function readSessions(dir: string): Promise<PersistedSession[]> {
  if (!(await fs.hasAccess(dir))) {
    return [];
  }
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch (err) {
    log.warn(`Failed to read persisted sessions directory: ${(err as Error).message}`);
    return [];
  }
  const jsonFiles = entries.filter((name) => name.endsWith('.json'));
  const parsed: PersistedSession[] = [];
  for (const name of jsonFiles) {
    const filePath = path.join(dir, name);
    try {
      const record = await readSessionFile(filePath);
      if (!record) {
        continue;
      }
      const {entry, raw} = record;
      const canonicalPath = sessionFilePath(entry.sessionId, dir);
      const canonicalName = path.basename(canonicalPath);
      if (name !== canonicalName) {
        try {
          await writeFile(canonicalPath, raw, {encoding: 'utf8', flag: 'wx', mode: PRIVATE_FILE_MODE});
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
            await removeDuplicateSessionFile(filePath, name, entry.sessionId);
            log.warn(
              `Skipping duplicate persisted session file ${name}: canonical file ${canonicalName} already exists`,
            );
            continue;
          }
          throw err;
        }
        await removeDuplicateSessionFile(filePath, name, entry.sessionId);
      }
      parsed.push(entry);
    } catch (err) {
      log.warn(`Skipping persisted session file ${name}: ${(err as Error).message}`);
    }
  }
  return parsed;
}

/**
 * Write a single persisted session atomically.
 *
 * Writes to a sibling `.tmp` file first and renames into place so a partial
 * write cannot leave the on-disk entry corrupt. Separate MCP processes may
 * still race on the final rename.
 */
export async function writePersistedSession(entry: PersistedSession): Promise<void> {
  const dir = getPersistenceDir();
  if (dir) {
    await inStore(dir, () => writeSession(entry, dir));
  }
}

async function writeSession(entry: PersistedSession, dir: string) {
  const target = sessionFilePath(entry.sessionId, dir);
  const tmp = `${target}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    await fs.mkdir(dir, {recursive: true});
    await migrateLegacySessionFile(entry.sessionId, dir);
    await writeFile(tmp, JSON.stringify(entry, null, 2), {
      encoding: 'utf8',
      flag: 'wx',
      mode: PRIVATE_FILE_MODE,
    });
    await fs.rename(tmp, target);
    await chmod(target, PRIVATE_FILE_MODE);
  } catch (err) {
    log.warn(`Failed to persist session ${entry.sessionId}: ${(err as Error).message}`);
    // Best-effort cleanup of the tmp file. Ignore if it does not exist.
    try {
      await fs.unlink(tmp);
    } catch {
      // ignore
    }
  }
}

/**
 * Remove a single persisted session file.
 *
 * No-op when the feature is disabled or the file does not exist.
 */
export async function removePersistedSession(sessionId: string): Promise<void> {
  const dir = getPersistenceDir();
  if (dir) {
    await inStore(dir, () => removeSessionFile(sessionId, dir));
  }
}

async function removeSessionFile(sessionId: string, dir: string) {
  await migrateLegacySessionFile(sessionId, dir);
  try {
    await fs.unlink(sessionFilePath(sessionId, dir));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return;
    }
    log.warn(`Failed to remove persisted session ${sessionId}: ${(err as Error).message}`);
  }
}

function sessionFilePath(sessionId: string, dir: string): string {
  const safeName = createHash('sha256').update(sessionId).digest('hex');
  return path.join(dir, `${safeName}.json`);
}

async function migrateLegacySessionFile(sessionId: string, dir: string): Promise<void> {
  const legacy = legacySessionFilePath(sessionId, dir);
  if (!legacy) {
    return;
  }
  const target = sessionFilePath(sessionId, dir);
  try {
    if (legacy === target || !(await fs.hasAccess(legacy))) {
      return;
    }

    if (await fs.hasAccess(target)) {
      await fs.unlink(legacy);
      return;
    }

    await fs.rename(legacy, target);
  } catch (err) {
    log.warn(`Failed to migrate legacy persisted session file for ${sessionId}: ${(err as Error).message}`);
  }
}

async function removeDuplicateSessionFile(filePath: string, name: string, sessionId: string): Promise<void> {
  try {
    await fs.unlink(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return;
    }
    log.warn(`Failed to remove duplicate persisted session file ${name} for ${sessionId}: ${(err as Error).message}`);
  }
}

function legacySessionFilePath(sessionId: string, dir: string): string | null {
  const legacyName = `${sessionId}.json`;
  if (path.basename(legacyName) !== legacyName) {
    return null;
  }
  return path.join(dir, legacyName);
}
