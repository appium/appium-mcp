import type {ContentResult, FastMCP} from 'fastmcp';
import {z} from 'zod';

import {getSessionId} from '../../session-store.js';
import {
  noActiveDriverSessionMessage,
  resolveDriver,
  errorResult,
  noActiveDriverSessionResult,
  toolErrorMessage,
} from '../tool-response.js';
import {activate} from './activate-app.js';
import {background, DEFAULT_BACKGROUND_SECONDS} from './background-app.js';
import {clear} from './clear-app.js';
import {deepLink} from './deep-link.js';
import {install} from './install-app.js';
import {isInstalled} from './is-app-installed.js';
import {list} from './list-apps.js';
import {queryState} from './query-app-state.js';
import {resolveAppId} from './resolve-app-id.js';
import {terminate} from './terminate-app.js';
import {uninstall} from './uninstall-app.js';

const APP_ACTIONS = [
  'activate',
  'terminate',
  'install',
  'uninstall',
  'list',
  'is_installed',
  'query_state',
  'background',
  'clear',
  'deep_link',
] as const;

export type AppAction = (typeof APP_ACTIONS)[number];

const schema = z.object({
  action: z
    .enum(APP_ACTIONS)
    .describe(
      'activate: foreground app; terminate: stop app; is_installed: check installation; ' +
        'clear: clear app data without uninstalling (all require id or name). ' +
        'install: requires path. uninstall: requires id/name; Android keepData is optional. ' +
        'list: optional iOS applicationType. ' +
        'query_state: get state 0=not installed,1=not running,2=background suspended,3=background,4=foreground (requires id or name). ' +
        'background: send foreground app to background; optional seconds (default 5). ' +
        'deep_link: requires url; id/name is optional.',
    ),
  id: z.string().optional().describe('Android package or iOS bundle ID; takes precedence over name.'),
  name: z
    .string()
    .optional()
    .describe(
      'App name. Clear and uninstall require a unique exact display name. Use id for a package or bundle identifier. An explicit id takes precedence.',
    ),
  path: z
    .string()
    .optional()
    .describe(
      'App file path or HTTP(S) URL; required for install. Embedded URL downloads require ALLOW_REMOTE_APP_URLS=true (default). Remote sessions resolve app inputs on the remote Appium server.',
    ),
  keepData: z.boolean().optional().describe('Android uninstall: preserve app data and cache.'),
  applicationType: z.enum(['User', 'System']).optional().describe('iOS list filter: User (default) or System.'),
  seconds: z
    .number()
    .min(-1)
    .max(86400)
    .optional()
    .describe(`Background duration; default ${DEFAULT_BACKGROUND_SECONDS}. Use -1 to remain in background.`),
  url: z.string().optional().describe('URL for deep_link (e.g. https://example.com or myapp://path).'),
  waitForLaunch: z.boolean().optional().describe('Android deep_link: wait for the activity to return; default true.'),
  sessionId: z.string().optional().describe('Session ID; defaults to the active session.'),
});

export default function app(server: FastMCP): void {
  server.addTool({
    name: 'appium_app_lifecycle',
    description: 'Manage app lifecycle, installation, state, data, and deep links.',
    parameters: schema,
    annotations: {
      readOnlyHint: false,
      openWorldHint: true,
    },
    execute: async (
      args: z.infer<typeof schema>,
      _context: Record<string, unknown> | undefined,
    ): Promise<ContentResult> => {
      const {action, path = '', url = ''} = args;
      // App lookup and dispatch can span a change of the active session.
      const sessionId = args.sessionId ?? getSessionId();
      if (!sessionId) {
        return noActiveDriverSessionResult();
      }

      if (action === 'install' && !path) {
        return errorResult('path is required for install');
      }
      if (action === 'deep_link' && !url) {
        return errorResult('url is required for deep_link');
      }
      const requiresId = !['list', 'install', 'background', 'deep_link'].includes(action);
      const lookupError = (message: string) =>
        errorResult(
          action === 'deep_link'
            ? `deep_link: failed to resolve app by name: ${message}`
            : `${String(action)}: failed to resolve app id: ${message}`,
        );
      if (requiresId && args.id !== undefined && !args.id.trim()) {
        return lookupError('App id must not be empty or whitespace.');
      }
      if (requiresId && args.id === undefined && !args.name) {
        return lookupError('Either id or name must be provided');
      }
      const lookupName = (requiresId || action === 'deep_link') && args.id === undefined ? args.name : undefined;
      if (lookupName && !lookupName.trim()) {
        return lookupError('App name must not be empty or whitespace.');
      }
      const resolved = await resolveDriver(sessionId);
      if (!resolved.ok) {
        return lookupName ? lookupError(noActiveDriverSessionMessage(sessionId)) : resolved.result;
      }
      const {driver} = resolved;
      if (action === 'list') {
        return list(driver, args.applicationType, sessionId);
      }
      if (action === 'background') {
        return background(driver, args.seconds ?? DEFAULT_BACKGROUND_SECONDS);
      }
      if (action === 'install') {
        return install(driver, path);
      }

      let id = args.id;
      if (lookupName) {
        try {
          id = await resolveAppId(lookupName, driver, action === 'clear' || action === 'uninstall' ? 'exact' : 'fuzzy');
        } catch (err: unknown) {
          return lookupError(toolErrorMessage(err));
        }
      }
      if (action === 'deep_link') {
        return deepLink(driver, url, id, args.waitForLaunch);
      }
      if (!id) {
        return lookupError('Either id or name must be provided');
      }
      if (action === 'activate') {
        return activate(driver, id);
      }
      if (action === 'terminate') {
        return terminate(driver, id);
      }
      if (action === 'uninstall') {
        return uninstall(driver, id, args.keepData);
      }
      if (action === 'is_installed') {
        return isInstalled(driver, id);
      }
      if (action === 'query_state') {
        return queryState(driver, id);
      }
      if (action === 'clear') {
        return clear(driver, id);
      }
      return errorResult(`Unknown action: ${String(action)}`);
    },
  });
}
