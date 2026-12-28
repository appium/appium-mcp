import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {describe, test, expect, jest, beforeEach} from '@jest/globals';

import type {ScreenshotDeps} from '../../../tools/interactions/screenshot.js';

const mockGetDriver = jest.fn((_sessionId?: string): any => null);
const mockSetSession = jest.fn(async () => {});
const mockReadPersistedSession = jest.fn(async (): Promise<any> => null);
const mockRemovePersistedSession = jest.fn(async () => {});
const mockAttachToRemoteSession = jest.fn(async (_opts: any): Promise<any> => ({}));
const mockValidateRemoteServerUrl = jest.fn((_url: string, _regex?: string) => {});
const mockGetScreenshot = jest.fn(async (_elementId?: string) => 'dGVzdA=='); // "test" base64
const mockClientSupportsMcpApps = jest.fn(() => false);
const mockIsMcpAppsEnabled = jest.fn(() => true);
const mockCreateUIResource = jest.fn((_uri: string) => ({}));
const mockCreateScreenshotViewerUI = jest.fn((_base64: string, _filepath: string) => '');
const mockAddUIResourceToResponse = jest.fn((response: any, factory: () => unknown) => ({
  content: [...response.content, factory()],
}));

jest.unstable_mockModule('../../../session-store.js', () => ({
  getDriver: mockGetDriver,
  setSession: mockSetSession,
  restoreSessionOnce: (_id: string, restore: (current: () => boolean) => Promise<void>) => restore(() => true),
}));

jest.unstable_mockModule('../../../persistence.js', () => ({
  readPersistedSession: mockReadPersistedSession,
  removePersistedSession: mockRemovePersistedSession,
  isSessionPersistenceEnabled: jest.fn(() => false),
  getPersistenceDir: jest.fn(() => null),
  writePersistedSession: jest.fn(async () => {}),
}));

jest.unstable_mockModule('../../../utils/url.js', () => ({
  attachToRemoteSession: mockAttachToRemoteSession,
  validateRemoteServerUrl: mockValidateRemoteServerUrl,
}));

const commands = {
  getScreenshot: mockGetScreenshot,
};
jest.unstable_mockModule('../../../drivers/adapter.js', () => ({adapterFor: () => commands}));

jest.unstable_mockModule('../../../logger.js', () => ({
  log: {debug: () => {}, info: () => {}, warn: () => {}, error: () => {}},
}));

jest.unstable_mockModule('../../../ui/mcp-apps.js', () => ({
  MCP_APP_MIME_TYPE: 'text/html;profile=mcp-app',
  clientSupportsMcpApps: mockClientSupportsMcpApps,
  isMcpAppsEnabled: mockIsMcpAppsEnabled,
}));

jest.unstable_mockModule('../../../ui/mcp-ui-utils.js', () => ({
  createUIResource: mockCreateUIResource,
  createScreenshotViewerUI: mockCreateScreenshotViewerUI,
  addUIResourceToResponse: mockAddUIResourceToResponse,
}));

const {executeScreenshot, default: registerScreenshot} = await import('../../../tools/interactions/screenshot.js');
const savedPath = join('/screenshots', 'screenshot_123.png');

function textFromResult(result: {
  content: Array<{type: string; text?: string}>;
  isError?: boolean;
}): string | undefined {
  const block = result.content[0];
  return block && 'text' in block ? block.text : undefined;
}

describe('executeScreenshot resolveDriver', () => {
  beforeEach(() => {
    mockGetDriver.mockReset();
    mockSetSession.mockReset();
    mockReadPersistedSession.mockReset();
    mockReadPersistedSession.mockResolvedValue(null);
    mockRemovePersistedSession.mockReset();
    mockAttachToRemoteSession.mockReset();
    mockValidateRemoteServerUrl.mockReset();
    mockGetScreenshot.mockReset();
    mockGetScreenshot.mockResolvedValue('dGVzdA==');
    mockClientSupportsMcpApps.mockReset();
    mockClientSupportsMcpApps.mockReturnValue(false);
    mockIsMcpAppsEnabled.mockReset();
    mockIsMcpAppsEnabled.mockReturnValue(true);
    mockCreateUIResource.mockClear();
    mockCreateScreenshotViewerUI.mockClear();
    mockAddUIResourceToResponse.mockClear();
  });

  test('takes a screenshot when an in-memory driver is available', async () => {
    mockGetDriver.mockReturnValue({} as any);

    const result = await executeScreenshot({
      returnRawBase64: true,
      sessionId: 's1',
    });

    expect(result.isError).toBeFalsy();
    expect(result.content[0]).toMatchObject({
      type: 'image',
      mimeType: 'image/png',
    });
    expect(mockGetScreenshot).toHaveBeenCalledTimes(1);
    expect(mockGetScreenshot).toHaveBeenCalledWith(undefined);
  });

  test('preserves concurrent captures and viewer identities in the same millisecond', async () => {
    mockGetDriver.mockReturnValue({});
    mockGetScreenshot.mockResolvedValueOnce('b25l').mockResolvedValueOnce('dHdv');
    const dir = await mkdtemp(join(tmpdir(), 'appium-screenshot-'));
    const originalDir = process.env.SCREENSHOTS_DIR;
    const clock = jest.spyOn(Date, 'now').mockReturnValue(123);
    try {
      process.env.SCREENSHOTS_DIR = dir;
      const results = await Promise.all([executeScreenshot({}), executeScreenshot({})]);
      expect(results.every((result) => !result.isError)).toBe(true);
      const calls = mockCreateScreenshotViewerUI.mock.calls;
      expect(calls).toHaveLength(2);
      const paths = calls.map(([, filepath]) => filepath);
      expect(paths).toContain(join(dir, 'screenshot_123.png'));
      expect(new Set(paths).size).toBe(2);
      for (const [data, filepath] of calls) {
        expect(await readFile(filepath)).toEqual(Buffer.from(data, 'base64'));
        expect(results.map(textFromResult)).toContain(`Screenshot saved successfully to: ${filepath}`);
      }
      expect(new Set(mockCreateUIResource.mock.calls.map(([uri]) => uri)).size).toBe(2);
      expect(mockGetScreenshot).toHaveBeenCalledTimes(2);
    } finally {
      clock.mockRestore();
      if (originalDir === undefined) {
        delete process.env.SCREENSHOTS_DIR;
      } else {
        process.env.SCREENSHOTS_DIR = originalDir;
      }
      await rm(dir, {recursive: true, force: true});
    }
  });

  test.each(['capture', 'mkdir', 'write'] as const)('reports %s failures without retrying', async (stage) => {
    mockGetDriver.mockReturnValue({});
    const deps = screenshotDeps();
    const operation = {capture: mockGetScreenshot, mkdir: deps.mkdir, write: deps.writeFile}[stage];
    operation.mockRejectedValueOnce(new Error('operation failed'));
    const result = await executeScreenshot({deps});
    expect(result.isError).toBe(true);
    expect(textFromResult(result)).toContain('operation failed');
    expect(operation).toHaveBeenCalledTimes(1);
    expect(mockCreateScreenshotViewerUI).not.toHaveBeenCalled();
  });

  test('keeps saved screenshot base64 out of model content for MCP Apps clients', async () => {
    mockGetDriver.mockReturnValue({} as any);
    const deps = screenshotDeps();

    const result = await executeScreenshot({
      deps,
      elementId: 'element-uuid-123',
      useMcpApps: true,
    });

    expect(mockGetScreenshot).toHaveBeenCalledWith('element-uuid-123');
    expect(deps.mkdir).toHaveBeenCalledWith('/screenshots', {recursive: true});
    expect(deps.writeFile).toHaveBeenCalledWith(savedPath, Buffer.from('test'), {flag: 'wx'});
    expect(result.content).toEqual([
      {
        type: 'text',
        text: `Screenshot saved successfully to: ${savedPath}`,
      },
    ]);
    expect(result.structuredContent).toEqual({
      screenshot: {
        data: 'dGVzdA==',
        mimeType: 'image/png',
        filepath: savedPath,
      },
    });
    expect(mockAddUIResourceToResponse).not.toHaveBeenCalled();
    expect(mockCreateScreenshotViewerUI).not.toHaveBeenCalled();
  });

  test('keeps the embedded screenshot viewer fallback for other clients', async () => {
    mockGetDriver.mockReturnValue({} as any);

    await executeScreenshot({deps: screenshotDeps()});

    expect(mockAddUIResourceToResponse).toHaveBeenCalledTimes(1);
    expect(mockCreateScreenshotViewerUI).toHaveBeenCalledWith('dGVzdA==', savedPath);
  });

  test('returns no-active-session error when nothing is available to rehydrate', async () => {
    mockGetDriver.mockReturnValue(null);

    const result = await executeScreenshot({
      returnRawBase64: true,
      sessionId: 'missing',
    });

    expect(result.isError).toBe(true);
    expect(textFromResult(result)).toMatch(/No active driver session/i);
    expect(mockGetScreenshot).not.toHaveBeenCalled();
  });

  test('rehydrates a persisted attached session before taking a screenshot', async () => {
    const remoteClient = {
      getTimeouts: jest.fn(async () => ({})),
    };
    mockGetDriver.mockReturnValue(null);
    mockReadPersistedSession.mockResolvedValue({
      sessionId: 'persisted-1',
      remoteServerUrl: 'http://remote:4723',
      ownership: 'attached',
      platform: 'Android',
      automationName: 'UiAutomator2',
      deviceName: 'emulator-5554',
      capabilities: {platformName: 'Android'},
    });
    mockAttachToRemoteSession.mockResolvedValue(remoteClient);
    mockSetSession.mockImplementationOnce(async () => {
      mockGetDriver.mockReturnValue(remoteClient);
    });

    const result = await executeScreenshot({
      returnRawBase64: true,
      sessionId: 'persisted-1',
    });

    expect(result.isError).toBeFalsy();
    expect(mockAttachToRemoteSession).toHaveBeenCalledWith(
      expect.objectContaining({
        remoteServerUrl: 'http://remote:4723',
        sessionId: 'persisted-1',
        capabilities: {platformName: 'Android'},
      }),
    );
    expect(mockSetSession).toHaveBeenCalled();
    expect(mockGetScreenshot).toHaveBeenCalledTimes(1);
  });

  test('does not rehydrate a persisted session disallowed by the current URL policy', async () => {
    const previousRule = process.env.REMOTE_SERVER_URL_ALLOW_REGEX;
    process.env.REMOTE_SERVER_URL_ALLOW_REGEX = '^https://allowed\\.example(?:/.*)?$';
    mockGetDriver.mockReturnValue(null);
    mockReadPersistedSession.mockResolvedValue({
      sessionId: 'persisted-disallowed',
      remoteServerUrl: 'http://metadata.internal/latest',
      ownership: 'attached',
      capabilities: {platformName: 'Android'},
    });
    mockValidateRemoteServerUrl.mockImplementation(() => {
      throw new Error('Invalid remoteServerUrl: http://metadata.internal/latest.');
    });

    try {
      const result = await executeScreenshot({
        returnRawBase64: true,
        sessionId: 'persisted-disallowed',
      });

      expect(result.isError).toBe(true);
      expect(mockValidateRemoteServerUrl).toHaveBeenCalledWith(
        'http://metadata.internal/latest',
        '^https://allowed\\.example(?:/.*)?$',
      );
      expect(mockAttachToRemoteSession).not.toHaveBeenCalled();
      expect(mockSetSession).not.toHaveBeenCalled();
      expect(mockRemovePersistedSession).not.toHaveBeenCalled();
    } finally {
      if (previousRule === undefined) {
        delete process.env.REMOTE_SERVER_URL_ALLOW_REGEX;
      } else {
        process.env.REMOTE_SERVER_URL_ALLOW_REGEX = previousRule;
      }
    }
  });
});

describe('appium_screenshot MCP Apps registration', () => {
  beforeEach(() => {
    mockClientSupportsMcpApps.mockReset();
    mockClientSupportsMcpApps.mockReturnValue(false);
    mockIsMcpAppsEnabled.mockReset();
    mockIsMcpAppsEnabled.mockReturnValue(true);
  });

  test('advertises the static viewer when MCP Apps are enabled', () => {
    const tool = registerTool();

    expect(tool._meta).toEqual({
      ui: {resourceUri: 'ui://appium-mcp/screenshot-viewer'},
    });
  });

  test('omits static viewer metadata when MCP Apps are disabled', () => {
    mockIsMcpAppsEnabled.mockReturnValue(false);

    expect(registerTool()._meta).toBeUndefined();
  });
});

function screenshotDeps() {
  return {
    writeFile: jest.fn<ScreenshotDeps['writeFile']>().mockResolvedValue(undefined),
    mkdir: jest.fn<ScreenshotDeps['mkdir']>().mockResolvedValue(undefined),
    resolveScreenshotDir: () => '/screenshots',
    dateNow: () => 123,
  };
}

function registerTool(): {
  execute: (args: Record<string, unknown>, context?: Record<string, unknown>) => Promise<any>;
  _meta?: unknown;
} {
  let definition: any;
  registerScreenshot({
    addTool(tool: any) {
      definition = tool;
    },
    sessions: [],
  } as any);
  return definition;
}
