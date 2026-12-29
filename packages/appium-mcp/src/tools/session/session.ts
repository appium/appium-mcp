import {isDeepStrictEqual} from 'node:util';

import type {FastMCP} from 'fastmcp';
import {z} from 'zod';

import {adapterFor} from '../../drivers/adapter.js';
import {getSessionInfo, type DriverInstance} from '../../session-store.js';
import type {Capabilities} from '../../session/capabilities.js';
import {resolveCapabilities} from '../../session/create.js';
import {expandAppiumOptions} from '../../utils/embedded-driver-options.js';
import {errorResult, textResult, toolErrorMessage} from '../tool-response.js';
import {attachSessionAction} from './attach-session.js';
import {createSessionAction, DRIVER_MODE_PLATFORMS} from './create-session.js';
import {deleteSessionAction} from './delete-session.js';
import {detachSessionAction} from './detach-session.js';
import {listSessionsAction} from './list-sessions.js';
import {selectSessionAction} from './select-session.js';

const SESSION_ACTIONS = ['create', 'attach', 'detach', 'delete', 'list', 'select'] as const;

const CREATE_SESSION_DESCRIPTION = [
  'Create a new Appium session.',
  'DEFAULT MODE (no remoteServerUrl): use unless the user explicitly provides a server URL.',
  '- Drivers run embedded inside this MCP server; no separate Appium process is needed.',
  '- Use select_device tool FIRST if available. Otherwise provide explicit capabilities for a prepared device. Ask for platform/device if unknown.',
  '- For iOS/tvOS simulators, run prepare_ios_simulator if available unless using an external WDA.',
  '- Call appium_session_management action=create with the selected platform and any returned capabilitiesHint serialized as capabilities.',
  '- Do NOT pass remoteServerUrl for local/embedded mode. NEVER invent a localhost URL.',
  'REMOTE SERVER MODE (only when user explicitly provides a URL):',
  '- Skip local device selection and preparation; do not call select_device.',
  '- Infer platform and device type from the request when possible; ask if unclear.',
  '- Use platform=general for non-Android/iOS drivers (Windows, macOS, custom); capabilities pass through without platform defaults.',
  '- Call appium_session_management action=create with platform, remoteServerUrl, and the requested capabilities.',
  '- Example: "create an iOS session at http://localhost:4723" means platform=ios and remoteServerUrl=http://localhost:4723; do not discover local devices.',
].join('\n');

function sessionSchema(localTasks: boolean) {
  return z.object({
    action: z
      .enum(localTasks ? ([...SESSION_ACTIONS, 'reuse'] as const) : SESSION_ACTIONS)
      .describe(
        (localTasks
          ? 'reuse: verify the active owned Android session for another task. Requires sessionId, platform=android and matching capabilities with explicit udid, appPackage and noReset=true. Retains app state. Obtain a fresh snapshot.\n'
          : '') +
          `create: ${CREATE_SESSION_DESCRIPTION}\n` +
          'attach: connect to an existing remote Appium session without taking ownership of its lifecycle. ' +
          'Requires remoteServerUrl and sessionId; capabilities are fetched from the remote server.\n' +
          'detach: remove an attached session from MCP without deleting the real remote session. Defaults to the active session.\n' +
          'delete: delete a session and clean up resources. Defaults to the active session.\n' +
          'list: list managed sessions with active flag, ownership, and current context.\n' +
          'select: set sessionId as the active session for subsequent calls; requires sessionId.',
      ),
    platform: z
      .enum(DRIVER_MODE_PLATFORMS)
      .optional()
      .describe(
        'Required for create. For local sessions, match the prepared or selected device. ' +
          'For remote sessions, infer from the request; general supports non-Android/iOS drivers (Windows, macOS, custom) and requires remoteServerUrl.',
      ),
    capabilities: z
      .string()
      .optional()
      .describe(
        'Optional W3C capabilities as a JSON string, e.g. \'{"appium:app":"/path/to/app","appium:platformVersion":"17.0"}\'. ' +
          'Create: overrides defaults for ios/android; passed through as-is for general. ' +
          'Common keys: appium:app, appium:deviceName, appium:udid, appium:platformVersion, appium:bundleId. ' +
          'When using capabilitiesHint from a preparation tool, serialize the full object to JSON; preserve boolean and numeric values. ' +
          'Attach: optional fallback values (e.g. \'{"platformName":"iOS"}\'); capabilities fetched from the server take precedence.',
      ),
    remoteServerUrl: z
      .string()
      .optional()
      .describe(
        'Remote Appium server URL for create or attach (e.g. http://localhost:4723). Omit to use local server for create.',
      ),
    sessionId: z
      .string()
      .optional()
      .describe(
        'Required for attach and select: the existing session to connect to or activate. ' +
          'For delete: session to delete. For detach: attached session to forget without stopping it. ' +
          'Delete/detach default to the active session when omitted.',
      ),
  });
}

async function reuseSession(
  reusable: WeakMap<DriverInstance, Capabilities>,
  id: string,
  capabilities?: Record<string, unknown>,
) {
  const entry = getSessionInfo(id);
  const udid = capabilities?.['appium:udid'];
  const app = capabilities?.['appium:appPackage'];
  if (
    !entry ||
    entry.ownership !== 'owned' ||
    entry.remoteServerUrl ||
    typeof udid !== 'string' ||
    !udid.trim() ||
    typeof app !== 'string' ||
    !app.trim() ||
    capabilities?.['appium:noReset'] !== true
  ) {
    return errorResult('Reuse requires an owned local session, explicit udid, appPackage and noReset=true');
  }
  const current = () =>
    entry.sessionId === id &&
    entry === getSessionInfo() &&
    !entry.isDeletingSession &&
    entry.currentContext === 'NATIVE_APP';
  const {finalCapabilities} = await resolveCapabilities({platform: 'android', capabilities}, false);
  // Policy may discard explicit inputs on both create and reuse. Matching the
  // stored request alone would then accept a different device or application.
  const effective = expandAppiumOptions(finalCapabilities);
  if (
    !current() ||
    effective['appium:udid'] !== udid ||
    effective['appium:appPackage'] !== app ||
    effective['appium:noReset'] !== true ||
    effective['appium:automationName'] !== 'UiAutomator2' ||
    !isDeepStrictEqual(reusable.get(entry.driver), structuredClone(finalCapabilities))
  ) {
    return errorResult('Expected the same active native Android session and capabilities');
  }
  const adapter = adapterFor(entry.driver);
  if ((await adapter.getCurrentContext()) !== 'NATIVE_APP' || !current()) {
    return errorResult('Expected the active native context');
  }
  await adapter.getWindowRect();
  if (!current()) {
    return errorResult('Session changed during readiness check');
  }
  return textResult(`Reused session with ID: ${id}. Reset app separately and obtain a fresh snapshot.`);
}

/** Register lifecycle operations with a private reuse registry only when opted in. */
export default function session(server: FastMCP, localTasks = false): void {
  const schema = sessionSchema(localTasks);
  const reusable = localTasks ? new WeakMap<DriverInstance, Capabilities>() : undefined;
  let checking = false;
  server.addTool({
    name: 'appium_session_management',
    description:
      'Manage Appium sessions. Use action=create to start a session, attach to connect to an existing one, detach to forget an attached session, delete to stop one, list to see all active sessions, or select to switch the active session.',
    parameters: schema,
    annotations: {
      destructiveHint: true,
      readOnlyHint: false,
      openWorldHint: false,
    },
    execute: async (args: z.infer<typeof schema>): Promise<any> => {
      try {
        // Parse capabilities: some LLMs (e.g. Gemini) pass a JSON string instead of an object.
        let parsedCapabilities: Record<string, any> | undefined;
        if (typeof args.capabilities === 'string') {
          try {
            parsedCapabilities = JSON.parse(args.capabilities) as Record<string, any>;
          } catch (err: unknown) {
            return errorResult(`Invalid capabilities JSON: ${toolErrorMessage(err)}`);
          }
        } else {
          parsedCapabilities = args.capabilities;
        }

        if (args.action === 'reuse') {
          if (
            !reusable ||
            checking ||
            !args.sessionId ||
            args.platform !== 'android' ||
            args.remoteServerUrl !== undefined
          ) {
            return errorResult('Reuse requires a private serial Android session with an explicit sessionId');
          }
          checking = true;
          try {
            return await reuseSession(reusable, args.sessionId, parsedCapabilities);
          } finally {
            checking = false;
          }
        }

        if (args.action === 'create') {
          if (!args.platform) {
            return errorResult('platform is required for create action');
          }
          return createSessionAction({
            reusable,
            platform: args.platform,
            capabilities: parsedCapabilities,
            remoteServerUrl: args.remoteServerUrl,
          });
        }

        if (args.action === 'attach') {
          if (!args.remoteServerUrl) {
            return errorResult('remoteServerUrl is required for attach action');
          }
          if (!args.sessionId) {
            return errorResult('sessionId is required for attach action');
          }
          return attachSessionAction({
            remoteServerUrl: args.remoteServerUrl,
            sessionId: args.sessionId,
            capabilities: parsedCapabilities,
          });
        }

        if (args.action === 'detach') {
          return detachSessionAction(args.sessionId);
        }

        if (args.action === 'delete') {
          return deleteSessionAction(args.sessionId);
        }

        if (args.action === 'list') {
          return listSessionsAction();
        }

        if (args.action === 'select') {
          if (!args.sessionId) {
            return errorResult('sessionId is required for select action');
          }
          return selectSessionAction(args.sessionId);
        }

        return errorResult(`Unknown action: ${String(args.action)}`);
      } catch (err: unknown) {
        return errorResult(`Session action '${String(args.action)}' failed: ${toolErrorMessage(err)}`);
      }
    },
  });
}
