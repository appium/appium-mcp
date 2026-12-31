import type {ContentResult} from 'fastmcp';

import {log} from '../../logger.js';
import {listSessions} from '../../session-store.js';
import {type Capabilities, type DRIVER_MODE_PLATFORMS} from '../../session/capabilities.js';
import {
  createSession,
  type CreateSessionRequest,
  SessionInputError,
  SessionCreationError,
} from '../../session/create.js';
import {getSelectedLocalDevice} from '../../session/device-selection.js';
import {createUIResource, createSessionDashboardUI, addUIResourceToResponse} from '../../ui/mcp-ui-utils.js';
import {sanitizeUrlForDisplay} from '../../utils/sensitive.js';
import {errorResult, textResult, toolErrorMessage} from '../tool-response.js';

export {DRIVER_MODE_PLATFORMS} from '../../session/capabilities.js';
export {getPortFromUrl, validateRemoteServerUrl} from '../../utils/url.js';

export async function createSessionAction(args: CreateSessionRequest): Promise<ContentResult> {
  try {
    const {platform} = args;
    const {sessionId, capabilities: finalCapabilities} = await createSession(args);
    const sessionIdStr = typeof sessionId === 'string' ? sessionId : String(sessionId || 'Unknown');

    log.info(`${platform.toUpperCase()} session created successfully with ID: ${sessionIdStr}`);

    const totalSessions = listSessions().length;

    const textResponse = textResult(
      `${platform.toUpperCase()} session created successfully with ID: ${sessionIdStr}\nPlatform: ${finalCapabilities.platformName}\nAutomation: ${finalCapabilities['appium:automationName']}\nDevice: ${finalCapabilities['appium:deviceName']}\nActive sessions: ${totalSessions}`,
    );
    const sessionCapabilities: Capabilities = finalCapabilities;

    return addUIResourceToResponse(textResponse, () =>
      createUIResource(
        `ui://appium-mcp/session-dashboard/${sessionIdStr}`,
        createSessionDashboardUI({
          sessionId: sessionIdStr,
          platform: sessionCapabilities.platformName,
          automationName: sessionCapabilities['appium:automationName'],
          deviceName: sessionCapabilities['appium:deviceName'],
          platformVersion: sessionCapabilities['appium:platformVersion'],
          udid: sessionCapabilities['appium:udid'],
        }),
      ),
    );
  } catch (error: unknown) {
    if (error instanceof SessionInputError) {
      return errorResult(error.message);
    }
    log.error('Error creating session:', toolErrorMessage(error));
    return errorResult(
      buildCreateSessionFailureMessage(error, {
        platform: args.platform,
        remoteServerUrl: args.remoteServerUrl,
        finalCapabilities: error instanceof SessionCreationError ? error.capabilities : undefined,
      }),
    );
  }
}

function buildCreateSessionFailureMessage(
  error: unknown,
  ctx: {
    platform: (typeof DRIVER_MODE_PLATFORMS)[number];
    remoteServerUrl?: string;
    finalCapabilities?: Capabilities;
  },
): string {
  const detail = toolErrorMessage(error);
  const base = `Failed to create session. ${detail}`;

  if (ctx.remoteServerUrl) {
    return `${base} remoteServerUrl="${sanitizeUrlForDisplay(ctx.remoteServerUrl)}".`;
  }

  if (/select_device/i.test(detail)) {
    return base;
  }

  const caps: Record<string, any> = ctx.finalCapabilities ?? {};
  const hasDeviceTarget =
    Boolean(caps['appium:udid'] || caps['appium:deviceName']) || Boolean(getSelectedLocalDevice());

  if (!hasDeviceTarget && (ctx.platform === 'ios' || ctx.platform === 'android')) {
    return `${base} For local sessions without appium:udid (or a prior select_device), use select_device with a matching platform or pass target device capabilities, then action=create.`;
  }

  return base;
}
