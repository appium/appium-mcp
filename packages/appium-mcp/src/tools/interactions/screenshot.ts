import {randomUUID} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';

import {fs} from '@appium/support';
import type {ContentResult, FastMCP} from 'fastmcp';
import {z} from 'zod';

import {adapterFor} from '../../drivers/adapter.js';
import {SCREENSHOT_VIEWER_URI} from '../../resources/screenshot-viewer.js';
import {elementUUIDScheme} from '../../schema.js';
import {clientSupportsMcpApps, isMcpAppsEnabled} from '../../ui/mcp-apps.js';
import {createUIResource, createScreenshotViewerUI, addUIResourceToResponse} from '../../ui/mcp-ui-utils.js';
import {imageUtil} from '../../utils/image.js';
import {resolveScreenshotDir} from '../../utils/paths.js';
import {resolveDriver, textResult, errorResult, toolErrorMessage} from '../tool-response.js';

export {resolveScreenshotDir};

export interface ScreenshotDeps {
  writeFile: (filePath: string, data: Buffer, options: {flag: 'wx'}) => Promise<unknown>;
  mkdir: (dirPath: string, options?: {recursive?: boolean}) => Promise<unknown>;
  resolveScreenshotDir: typeof resolveScreenshotDir;
  dateNow: () => number;
}

const defaultDeps: ScreenshotDeps = {
  writeFile,
  mkdir: async (dirPath) => await fs.mkdirp(dirPath),
  resolveScreenshotDir,
  dateNow: () => Date.now(),
};

async function saveScreenshot(deps: ScreenshotDeps, data: Buffer) {
  const timestamp = String(deps.dateNow());
  const dir = deps.resolveScreenshotDir();
  await deps.mkdir(dir, {recursive: true});

  const save = async (id: string) => {
    const filepath = join(dir, `screenshot_${id}.png`);
    await deps.writeFile(filepath, data, {flag: 'wx'});
    return {id, filepath};
  };
  try {
    return await save(timestamp);
  } catch (err) {
    // Concurrent sessions can capture within the same millisecond.
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw err;
    }
    return save(`${timestamp}-${randomUUID()}`);
  }
}

export async function executeScreenshot(opts: {
  deps?: ScreenshotDeps;
  elementId?: string;
  maxWidth?: number;
  returnRawBase64?: boolean;
  sessionId?: string;
  useMcpApps?: boolean;
}): Promise<ContentResult> {
  const {deps = defaultDeps, elementId, maxWidth, returnRawBase64, sessionId, useMcpApps = false} = opts;

  const resolved = await resolveDriver(sessionId);
  if (!resolved.ok) {
    return resolved.result;
  }
  const {driver} = resolved;

  try {
    const screenshotBase64 = await adapterFor(driver).getScreenshot(elementId);

    // Convert base64 to buffer
    const originalBuffer = Buffer.from(screenshotBase64, 'base64');

    // Resize if maxWidth is provided and image is wider
    let screenshotBuffer: Buffer = originalBuffer;
    let displayBase64 = screenshotBase64;
    if (maxWidth !== undefined) {
      const sharp = imageUtil.requireSharp();
      const metadata = await sharp(originalBuffer).metadata();
      if (metadata.width !== undefined && metadata.width > maxWidth) {
        const resizedBuffer = await sharp(originalBuffer).resize({width: maxWidth}).png().toBuffer();
        screenshotBuffer = Buffer.from(resizedBuffer);
        displayBase64 = screenshotBuffer.toString('base64');
      }
    }

    // Return the raw base64 image without touching the disk. Useful when the
    // server runs on a remote machine where the saved file is not reachable.
    if (returnRawBase64) {
      return {
        content: [
          {
            type: 'image',
            data: displayBase64,
            mimeType: 'image/png',
          },
        ],
      };
    }

    const {id, filepath} = await saveScreenshot(deps, screenshotBuffer);
    const textResponse = textResult(`Screenshot saved successfully to: ${filepath}`);

    // MCP Apps-capable clients receive the image through structuredContent.
    // It remains available to the viewer without adding base64 data to model
    // context or duplicating it inside generated HTML.
    if (useMcpApps) {
      return {
        ...textResponse,
        structuredContent: {
          screenshot: {
            data: displayBase64,
            mimeType: 'image/png',
            filepath,
          },
        },
      };
    }

    // Add interactive screenshot viewer UI
    return addUIResourceToResponse(textResponse, () =>
      createUIResource(`ui://appium-mcp/screenshot-viewer/${id}`, createScreenshotViewerUI(displayBase64, filepath)),
    );
  } catch (err: unknown) {
    return errorResult(`Failed to take screenshot. err: ${toolErrorMessage(err)}`);
  }
}

const screenshotSchema = z.object({
  elementUUID: elementUUIDScheme.optional().describe('Capture this element; omit for the full screen.'),
  maxWidth: z.number().optional().describe('Resize to at most this width in pixels, preserving aspect ratio.'),
  returnRawBase64: z
    .boolean()
    .default(false)
    .describe(
      'Return inline PNG instead of saving, for explicit manual use when the server file is inaccessible. ' +
        'LLMs must keep false and use the saved path.',
    ),
  sessionId: z.string().optional().describe('Session ID; defaults to the active session.'),
});

export default function screenshot(server: FastMCP): void {
  const mcpAppsEnabled = isMcpAppsEnabled();
  server.addTool({
    name: 'appium_screenshot',
    description: 'Take a screenshot and save as PNG. Optionally provide elementUUID to capture only that element.',
    _meta: mcpAppsEnabled ? {ui: {resourceUri: SCREENSHOT_VIEWER_URI}} : undefined,
    parameters: screenshotSchema,
    annotations: {
      readOnlyHint: false,
      openWorldHint: false,
    },
    execute: async (
      args: z.infer<typeof screenshotSchema>,
      context: Record<string, unknown> | undefined,
    ): Promise<ContentResult> =>
      executeScreenshot({
        elementId: args.elementUUID,
        maxWidth: args.maxWidth,
        returnRawBase64: args.returnRawBase64,
        sessionId: args.sessionId,
        useMcpApps: mcpAppsEnabled && clientSupportsMcpApps(server, context),
      }),
  });
}
