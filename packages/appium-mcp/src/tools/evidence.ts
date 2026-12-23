import {createHash, randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import type {ContentResult} from 'fastmcp';

import pkg from '../../package.json' with {type: 'json'};
import type {DriverInstance} from '../drivers/types.js';
import {stringValue} from '../utils/string-value.js';

/**
 * Structured, machine-readable trace of a single tool action, so CI and agents
 *  can diagnose failures without parsing prose.
 *
 * This is an *action* record. A future run-level bundle may reference many of
 * these plus heavier artifacts (screenshots, page source).
 */
export interface ActionEvidenceRecord {
  schemaVersion: 1;
  producer: {name: 'appium-mcp'; version: string};
  evidenceId: string;
  status: 'success' | 'error';
  /**
   * Action-specific details. `stage`/`locator`/`element` are optional because
   * they only apply to tools that resolve or interact with elements (find,
   * gesture); tools like screenshot carry just `name`.
   */
  action: {
    name: string;
    stage?: EvidenceStage;
    locator?: {strategy: string; selector: string};
    element?: {webdriverId: string};
  };
  context?: {
    platform?: string;
    contextName?: string;
  };
  timing: {startedAt: string; finishedAt: string; durationMs: number};
  error?: {code: EvidenceErrorCode; message: string};
}

export type EvidenceStage = 'locate' | 'interact' | 'capture';

export type EvidenceErrorCode =
  | 'ELEMENT_NOT_FOUND'
  | 'TIMEOUT'
  | 'STALE_ELEMENT'
  | 'CONTEXT_NOT_AVAILABLE'
  | 'INVALID_SELECTOR'
  | 'ACTION_FAILED';

const EVIDENCE_MIME_TYPE = 'application/vnd.appium.evidence+json';

export interface EvidenceManifestArtifact {
  kind: 'action';
  evidenceId: string;
  /** POSIX-style path relative to the run bundle directory. */
  path: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
}

/**
 * Run-level manifest indexing persisted evidence artifacts for CI/audit review.
 * Explicit capture flags distinguish "disabled" from "nothing was emitted".
 */
export interface EvidenceBundleManifest {
  schemaVersion: 1;
  producer: {name: 'appium-mcp'; version: string};
  runId: string;
  createdAt: string;
  updatedAt: string;
  capture: {
    actions: boolean;
    screenshots: boolean;
    pageSource: boolean;
    logs: boolean;
  };
  artifacts: EvidenceManifestArtifact[];
}

interface ActiveEvidenceBundle {
  baseDir: string;
  runDir: string;
  manifest: EvidenceBundleManifest;
}

let activeBundle: ActiveEvidenceBundle | null = null;

/** Inputs a handler supplies to describe the action it performed. */
export interface EvidenceInput {
  name: string;
  startedAt: number;
  stage?: EvidenceStage;
  locator?: ActionEvidenceRecord['action']['locator'];
  element?: ActionEvidenceRecord['action']['element'];
  context?: ActionEvidenceRecord['context'];
  error?: unknown;
}

/**
 * When disabled, evidence is never built or attached and tool
 * responses are byte-for-byte unchanged.
 */
export function isEvidenceEnabled(): boolean {
  const raw = process.env.APPIUM_MCP_EVIDENCE?.trim().toLowerCase();
  return raw === '1' || raw === 'true';
}

/**
 * Optional directory where per-run evidence bundles (`actions/*.json` +
 * `manifest.json`) are written. Disabled by default when unset or blank.
 */
export function getEvidenceBundleDir(): string | undefined {
  const raw = process.env.APPIUM_MCP_EVIDENCE_DIR?.trim();
  return raw ? raw : undefined;
}

/** Return the active per-run bundle directory path if one has been initialized. */
export function getActiveEvidenceBundleDir(): string | undefined {
  return activeBundle?.runDir;
}

/** Clear the active per-run bundle state so the next persisted action starts a new run. */
export function resetEvidenceBundle(): void {
  activeBundle = null;
}

/**
 * Attach an evidence record to an existing tool result as a `resource` content
 * block, leaving the original text untouched. No-op when evidence is disabled.
 */
export function withEvidence(result: ContentResult, input: EvidenceInput): ContentResult {
  if (!isEvidenceEnabled()) {
    return result;
  }
  const record = buildRecord(result, input);
  const serialized = JSON.stringify(record);
  persistActionRecord(record, serialized);
  return {
    ...result,
    content: [
      ...result.content,
      {
        type: 'resource',
        resource: {
          uri: `evidence://${record.evidenceId}`,
          mimeType: EVIDENCE_MIME_TYPE,
          text: serialized,
        },
      },
    ],
  };
}

/**
 * Snapshot the resolved driver's platform and current context for the evidence
 * record. Returns undefined when there is no session to read, so the field is
 * simply omitted. The session-store import is deferred until evidence is
 * enabled so the disabled path pulls in no driver dependencies.
 */
export async function evidenceContext(
  sessionId: string | undefined,
  driver: DriverInstance,
): Promise<ActionEvidenceRecord['context'] | undefined> {
  if (!isEvidenceEnabled()) {
    return undefined;
  }
  const {getSessionInfo} = await import('../session-store.js');
  const info = getSessionInfo(sessionId ?? driver.sessionId ?? undefined);
  if (!info || info.driver !== driver) {
    return undefined;
  }
  return {
    ...(info.metadata.platform ? {platform: info.metadata.platform} : {}),
    ...(info.currentContext ? {contextName: info.currentContext} : {}),
  };
}

/**
 * Map a raw Appium/WebDriver error to a stable, normalized code. The codes are
 * also the foundation for failure-reason hypotheses. Inspects the error name
 * first, then the message, falling back to ACTION_FAILED.
 */
export function classifyError(err: unknown): EvidenceErrorCode {
  const name = err instanceof Error ? err.name : '';
  const message = (err instanceof Error ? err.message : String(err)) ?? '';
  const haystack = `${name} ${message}`.toLowerCase();

  if (/no such element|could not be located|element not found/.test(haystack)) {
    return 'ELEMENT_NOT_FOUND';
  }
  if (/stale element/.test(haystack)) {
    return 'STALE_ELEMENT';
  }
  if (/timed? ?out|timeout/.test(haystack)) {
    return 'TIMEOUT';
  }
  if (/no such context|context.*not.*(found|available)/.test(haystack)) {
    return 'CONTEXT_NOT_AVAILABLE';
  }
  if (/invalid selector|invalid.*(locator|xpath)/.test(haystack)) {
    return 'INVALID_SELECTOR';
  }
  return 'ACTION_FAILED';
}

function buildRecord(result: ContentResult, input: EvidenceInput): ActionEvidenceRecord {
  const finished = Date.now();
  const status: ActionEvidenceRecord['status'] = result.isError || input.error !== undefined ? 'error' : 'success';

  return {
    schemaVersion: 1,
    producer: {name: 'appium-mcp', version: pkg.version},
    evidenceId: randomUUID(),
    status,
    action: {
      name: input.name,
      ...(input.stage ? {stage: input.stage} : {}),
      ...(input.locator ? {locator: input.locator} : {}),
      ...(input.element ? {element: input.element} : {}),
    },
    ...(input.context ? {context: input.context} : {}),
    timing: {
      startedAt: new Date(input.startedAt).toISOString(),
      finishedAt: new Date(finished).toISOString(),
      durationMs: finished - input.startedAt,
    },
    ...(status === 'error' ? {error: buildError(input.error, result)} : {}),
  };
}

/**
 * Resolve the error message, then classify from the same source so the code
 * and message always agree — handlers that swallow errors only expose the
 * result text, so fall back to that when no error object is passed.
 */
function buildError(err: unknown, result: ContentResult): NonNullable<ActionEvidenceRecord['error']> {
  const message = errorMessage(err, result);
  return {code: classifyError(err ?? message), message};
}

function errorMessage(err: unknown, result: ContentResult): string {
  if (err instanceof Error) {
    return err.message;
  }
  if (err !== undefined) {
    return stringValue(err);
  }
  const text = result.content.find((c) => c.type === 'text');
  return text && 'text' in text ? text.text : 'Unknown error';
}

function persistActionRecord(record: ActionEvidenceRecord, serialized: string): void {
  const baseDir = getEvidenceBundleDir();
  if (!baseDir) {
    return;
  }

  try {
    const resolvedBase = path.resolve(baseDir);
    if (!activeBundle || activeBundle.baseDir !== resolvedBase) {
      const runId = randomUUID();
      const runDir = path.join(resolvedBase, runId);
      const now = new Date().toISOString();
      fs.mkdirSync(path.join(runDir, 'actions'), {recursive: true});
      activeBundle = {
        baseDir: resolvedBase,
        runDir,
        manifest: {
          schemaVersion: 1,
          producer: {name: 'appium-mcp', version: pkg.version},
          runId,
          createdAt: now,
          updatedAt: now,
          capture: {
            actions: true,
            screenshots: false,
            pageSource: false,
            logs: false,
          },
          artifacts: [],
        },
      };
    }

    const seq = String(activeBundle.manifest.artifacts.length + 1).padStart(4, '0');
    const fileName = `${seq}-${record.evidenceId}.json`;
    const relativePath = `actions/${fileName}`;
    const diskPath = path.join(activeBundle.runDir, 'actions', fileName);
    fs.writeFileSync(diskPath, serialized, 'utf8');

    activeBundle.manifest.artifacts.push({
      kind: 'action',
      evidenceId: record.evidenceId,
      path: relativePath,
      mimeType: EVIDENCE_MIME_TYPE,
      sizeBytes: Buffer.byteLength(serialized, 'utf8'),
      sha256: createHash('sha256').update(serialized, 'utf8').digest('hex'),
    });
    activeBundle.manifest.updatedAt = new Date().toISOString();
    fs.writeFileSync(
      path.join(activeBundle.runDir, 'manifest.json'),
      `${JSON.stringify(activeBundle.manifest, null, 2)}\n`,
      'utf8',
    );
  } catch {
    // Evidence persistence is best-effort and must never break a tool response.
  }
}
