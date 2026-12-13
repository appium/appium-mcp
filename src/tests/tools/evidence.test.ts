import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {describe, test, expect, jest, beforeEach, afterEach} from '@jest/globals';
import type {ContentResult} from 'fastmcp';

import type {ActionEvidenceRecord, EvidenceBundleManifest} from '../../tools/evidence.js';

// Mock the session store to avoid pulling in the native drivers it imports.
jest.unstable_mockModule('../../session-store', () => ({
  getSessionInfo: jest.fn(() => null),
}));

const {
  classifyError,
  getActiveEvidenceBundleDir,
  getEvidenceBundleDir,
  isEvidenceEnabled,
  resetEvidenceBundle,
  withEvidence,
} = await import('../../tools/evidence.js');

const ENV_KEY = 'APPIUM_MCP_EVIDENCE';
const DIR_ENV_KEY = 'APPIUM_MCP_EVIDENCE_DIR';

function enableEvidence(value = '1'): void {
  process.env[ENV_KEY] = value;
}

const textResult = (text: string): ContentResult => ({
  content: [{type: 'text', text}],
});
const errorResult = (text: string): ContentResult => ({
  content: [{type: 'text', text}],
  isError: true,
});

function readRecord(result: ContentResult): ActionEvidenceRecord {
  const block = result.content.find((c) => c.type === 'resource');
  const text = block?.type === 'resource' && 'text' in block.resource ? block.resource.text : undefined;
  if (typeof text !== 'string') {
    throw new Error('no evidence resource block found');
  }
  return JSON.parse(text) as ActionEvidenceRecord;
}

describe('classifyError', () => {
  test.each([
    ['An element could not be located on the page', 'ELEMENT_NOT_FOUND'],
    ['no such element: unable to find', 'ELEMENT_NOT_FOUND'],
    ['stale element reference', 'STALE_ELEMENT'],
    ['The operation timed out after 10000ms', 'TIMEOUT'],
    ['no such context WEBVIEW_x', 'CONTEXT_NOT_AVAILABLE'],
    ['invalid selector: //[', 'INVALID_SELECTOR'],
    ['something unexpected exploded', 'ACTION_FAILED'],
  ])('maps %j -> %s', (message, code) => {
    expect(classifyError(new Error(message))).toBe(code);
  });

  test('accepts non-Error values', () => {
    expect(classifyError('plain timeout string')).toBe('TIMEOUT');
    expect(classifyError(undefined)).toBe('ACTION_FAILED');
  });
});

describe('isEvidenceEnabled', () => {
  const original = process.env[ENV_KEY];
  afterEach(() => {
    if (original === undefined) {
      delete process.env[ENV_KEY];
    } else {
      process.env[ENV_KEY] = original;
    }
  });

  test.each(['1', 'true', 'TRUE'])('enabled for %j', (value) => {
    process.env[ENV_KEY] = value;
    expect(isEvidenceEnabled()).toBe(true);
  });

  test.each(['0', 'false', '', undefined])('disabled for %j', (value) => {
    if (value === undefined) {
      delete process.env[ENV_KEY];
    } else {
      process.env[ENV_KEY] = value;
    }
    expect(isEvidenceEnabled()).toBe(false);
  });
});

describe('withEvidence', () => {
  const original = process.env[ENV_KEY];
  beforeEach(() => {
    delete process.env[ENV_KEY];
  });
  afterEach(() => {
    if (original === undefined) {
      delete process.env[ENV_KEY];
    } else {
      process.env[ENV_KEY] = original;
    }
  });

  test('is a no-op when disabled', () => {
    const result = textResult('ok');
    const out = withEvidence(result, {
      name: 'appium_find_element',
      stage: 'locate',
      startedAt: Date.now(),
    });
    expect(out).toBe(result);
    expect(out.content).toHaveLength(1);
  });

  test('appends a resource block without mutating the text', () => {
    enableEvidence();
    const out = withEvidence(textResult("elementId 'abc'\nfound"), {
      name: 'appium_find_element',
      stage: 'locate',
      startedAt: Date.now(),
      locator: {strategy: 'accessibility id', selector: 'login'},
      element: {webdriverId: 'abc'},
    });

    expect(out.content[0]).toEqual({
      type: 'text',
      text: "elementId 'abc'\nfound",
    });
    const block = out.content[1];
    expect(block.type).toBe('resource');
    if (block.type === 'resource') {
      expect(block.resource.uri).toMatch(/^evidence:\/\//);
      expect(block.resource.mimeType).toBe('application/vnd.appium.evidence+json');
    }
  });

  test('builds a success record', () => {
    enableEvidence();
    const startedAt = Date.now();
    const record = readRecord(
      withEvidence(textResult('found'), {
        name: 'appium_find_element',
        stage: 'locate',
        startedAt,
        locator: {strategy: 'id', selector: 'btn'},
        element: {webdriverId: 'el-1'},
      }),
    );

    expect(record.schemaVersion).toBe(1);
    expect(record.producer.name).toBe('appium-mcp');
    expect(record.evidenceId).toEqual(expect.any(String));
    expect(record.status).toBe('success');
    expect(record.action.name).toBe('appium_find_element');
    expect(record.action.stage).toBe('locate');
    expect(record.action.locator).toEqual({strategy: 'id', selector: 'btn'});
    expect(record.action.element).toEqual({webdriverId: 'el-1'});
    expect(record.error).toBeUndefined();
    expect(record.timing.durationMs).toBeGreaterThanOrEqual(0);
    expect(record.timing.startedAt).toBe(new Date(startedAt).toISOString());
  });

  test('classifies error from the passed error object', () => {
    enableEvidence();
    const record = readRecord(
      withEvidence(errorResult('Failed to find element. Error: stale'), {
        name: 'appium_find_element',
        stage: 'locate',
        startedAt: Date.now(),
        error: new Error('stale element reference'),
      }),
    );

    expect(record.status).toBe('error');
    expect(record.error?.code).toBe('STALE_ELEMENT');
    expect(record.error?.message).toBe('stale element reference');
  });

  test('falls back to result text when no error object is supplied', () => {
    enableEvidence();
    const record = readRecord(
      withEvidence(errorResult('The operation timed out'), {
        name: 'appium_gesture',
        stage: 'interact',
        startedAt: Date.now(),
      }),
    );

    expect(record.status).toBe('error');
    expect(record.error?.code).toBe('TIMEOUT');
    expect(record.error?.message).toBe('The operation timed out');
  });
});

describe('run-level evidence bundle persistence', () => {
  const originalEvidence = process.env[ENV_KEY];
  const originalDir = process.env[DIR_ENV_KEY];
  let tempRoot: string;

  beforeEach(() => {
    delete process.env[ENV_KEY];
    delete process.env[DIR_ENV_KEY];
    resetEvidenceBundle();
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'appium-mcp-evidence-'));
  });

  afterEach(() => {
    resetEvidenceBundle();
    if (originalEvidence === undefined) {
      delete process.env[ENV_KEY];
    } else {
      process.env[ENV_KEY] = originalEvidence;
    }
    if (originalDir === undefined) {
      delete process.env[DIR_ENV_KEY];
    } else {
      process.env[DIR_ENV_KEY] = originalDir;
    }
    fs.rmSync(tempRoot, {recursive: true, force: true});
  });

  test('getEvidenceBundleDir returns undefined when unset or blank', () => {
    expect(getEvidenceBundleDir()).toBeUndefined();
    process.env[DIR_ENV_KEY] = '   ';
    expect(getEvidenceBundleDir()).toBeUndefined();
    process.env[DIR_ENV_KEY] = `  ${tempRoot}  `;
    expect(getEvidenceBundleDir()).toBe(tempRoot);
  });

  test('writes nothing when APPIUM_MCP_EVIDENCE_DIR is unset or evidence is disabled', () => {
    enableEvidence();
    withEvidence(textResult('ok'), {name: 'appium_find_element', stage: 'locate', startedAt: Date.now()});
    expect(getActiveEvidenceBundleDir()).toBeUndefined();
    expect(fs.readdirSync(tempRoot)).toHaveLength(0);

    delete process.env[ENV_KEY];
    process.env[DIR_ENV_KEY] = tempRoot;
    withEvidence(textResult('ok'), {name: 'appium_find_element', stage: 'locate', startedAt: Date.now()});
    expect(getActiveEvidenceBundleDir()).toBeUndefined();
    expect(fs.readdirSync(tempRoot)).toHaveLength(0);
  });

  test('persists emitted action records and manifest.json with sizeBytes, sha256, and capture settings', () => {
    enableEvidence();
    process.env[DIR_ENV_KEY] = tempRoot;

    const firstOut = withEvidence(textResult('found'), {
      name: 'appium_find_element',
      stage: 'locate',
      startedAt: Date.now(),
      locator: {strategy: 'id', selector: 'submit'},
      element: {webdriverId: 'el-1'},
    });
    const secondOut = withEvidence(errorResult('The operation timed out'), {
      name: 'appium_gesture',
      stage: 'interact',
      startedAt: Date.now(),
    });

    const firstRecord = readRecord(firstOut);
    const secondRecord = readRecord(secondOut);
    const runDir = getActiveEvidenceBundleDir();
    if (!runDir) {
      throw new Error('expected active evidence bundle directory');
    }
    expect(path.dirname(runDir)).toBe(path.resolve(tempRoot));

    const manifestPath = path.join(runDir, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as EvidenceBundleManifest;

    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.producer.name).toBe('appium-mcp');
    expect(manifest.runId).toBe(path.basename(runDir));
    expect(manifest.capture).toEqual({
      actions: true,
      screenshots: false,
      pageSource: false,
      logs: false,
    });
    expect(manifest.artifacts).toHaveLength(2);

    const expectedRecords = [firstRecord, secondRecord];
    manifest.artifacts.forEach((artifact, idx) => {
      expect(artifact.kind).toBe('action');
      expect(artifact.evidenceId).toBe(expectedRecords[idx].evidenceId);
      expect(artifact.mimeType).toBe('application/vnd.appium.evidence+json');
      expect(artifact.path).toMatch(/^actions\/\d{4}-.+\.json$/);

      const diskPath = path.join(runDir, ...artifact.path.split('/'));
      const raw = fs.readFileSync(diskPath, 'utf8');
      expect(JSON.parse(raw)).toEqual(expectedRecords[idx]);
      expect(artifact.sizeBytes).toBe(Buffer.byteLength(raw, 'utf8'));
      expect(artifact.sha256).toBe(createHash('sha256').update(raw, 'utf8').digest('hex'));
    });
  });

  test('does not fail the tool response if bundle directory cannot be written', () => {
    const blockingFile = path.join(tempRoot, 'not-a-dir');
    fs.writeFileSync(blockingFile, 'x', 'utf8');

    enableEvidence();
    process.env[DIR_ENV_KEY] = blockingFile;

    const out = withEvidence(textResult('ok'), {
      name: 'appium_find_element',
      stage: 'locate',
      startedAt: Date.now(),
    });
    expect(out.content[0]).toEqual({type: 'text', text: 'ok'});
    expect(readRecord(out).status).toBe('success');
  });
});
