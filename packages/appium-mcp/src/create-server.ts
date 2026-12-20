/**
 * createAppiumMcpServer — public factory for custom Appium MCP servers.
 *
 * Usage:
 * ```ts
 * import { createAppiumMcpServer } from 'appium-mcp/core';
 *
 * const server = await createAppiumMcpServer({
 *   plugins: [new CheckoutPlugin(), new LoginGuardPlugin()],
 * });
 *
 * await server.start({ transportType: 'stdio' });
 * ```
 */

import {FastMCP} from 'fastmcp';

import pkg from '../package.json' with {type: 'json'};
import {createHttpOriginPolicy} from './http-security.js';
import log, {configureStdioTransportLogging} from './logger.js';
import {PluginManager} from './plugin.js';
import type {AppiumMcpPlugin} from './plugin.js';
import {installPolicy, type AppiumMcpPolicy} from './policy.js';
import registerResources from './resources/index.js';
import {safeDeleteAllSessions, listSessions} from './session-store.js';
import {initializeOpenTelemetry} from './telemetry/init.js';
import {installTelemetryWrappers} from './telemetry/wrapOperations.js';
import registerTools from './tools/index.js';
import {DEFAULT_HTTP_STREAM_OPTIONS, TRANSPORT_TYPES} from './transport.js';
import {validateConnectionPolicyEnv} from './utils/env.js';

const SERVER_VERSION = pkg.version as `${number}.${number}.${number}`;

const DEFAULT_INTERACTION_INSTRUCTIONS =
  '- Use appium_gesture for taps and drags; when something is off-screen, use action=scroll_to_element instead of spamming appium_find_element alone.';

function serverInstructions(interaction = DEFAULT_INTERACTION_INSTRUCTIONS, additional?: string) {
  return [
    'Appium mobile automation through MCP. Defaults that avoid broken flows:',
    '- Use an active driver session. To create one locally, use select_device if available, then appium_session_management (action=create). Attach to a remote session when the user supplies a server URL.',
    '- Call only tools this server actually registers (appium_find_element, appium_gesture, appium_session_management, etc.); do not invent tool names or aliases.',
    '- Prefer stable locators: accessibility id and id before long xpath; use xpath only when nothing else works.',
    interaction,
    '- For local install, doctor, or smoke tests, use appium_skills if registered.',
    additional,
  ]
    .filter(Boolean)
    .join('\n');
}

const FAST_MCP_LOGGER = {
  debug: (...args: unknown[]) => log.debug(...args),
  error: (...args: unknown[]) => log.error(...args),
  info: (...args: unknown[]) => log.info(...args),
  log: (...args: unknown[]) => log.info(...args),
  warn: (...args: unknown[]) => log.warn(...args),
};

export interface CreateAppiumMcpServerOptions {
  /**
   * List of plugins to register with the server.
   * Plugin names should be unique; duplicate names are skipped with a warning.
   * Plugins are initialized in registration order.
   */
  plugins?: AppiumMcpPlugin[];

  /**
   * Override the server name shown to MCP clients.
   * @default 'MCP Appium'
   */
  serverName?: string;

  /**
   * Override the server version shown to MCP clients.
   * @default package.json version
   */
  serverVersion?: `${number}.${number}.${number}`;

  /**
   * Additional instructions appended to the server instructions.
   */
  additionalInstructions?: string;

  /**
   * Lightweight allowlist policy for registered tools and resources.
   *
   * Empty allowlists allow all matching target kinds. Non-empty allowlists hide
   * nonmatching capabilities from discovery by skipping registration.
   */
  policy?: AppiumMcpPolicy;
}

type DisconnectSessionPolicy = 'delete_all' | 'skip';

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Factory function that creates and wires a fully-configured Appium MCP server,
 * with optional plugin support.
 *
 * This is the main public entry point for building a custom Appium-based MCP
 * server.  It replicates the setup that the default `server.ts` performs, while
 * also registering plugin tools and lifecycle hooks.
 *
 * @returns A promise resolving to a configured `FastMCP` instance ready to be `start()`-ed.
 */
export async function createAppiumMcpServer(options: CreateAppiumMcpServerOptions = {}): Promise<FastMCP> {
  return buildServer(options);
}

/** Internal hook for hosting the experimental catalog below policy and execution wrappers. */
export async function buildServer(
  options: CreateAppiumMcpServerOptions,
  prepareRegistry?: (server: FastMCP) => void,
): Promise<FastMCP> {
  validateConnectionPolicyEnv();
  const {
    plugins = [],
    serverName = 'MCP Appium',
    serverVersion = SERVER_VERSION,
    additionalInstructions,
    policy,
  } = options;

  const httpOriginPolicy = createHttpOriginPolicy();
  const server = new FastMCP({
    name: serverName,
    version: serverVersion,
    instructions: serverInstructions(undefined, additionalInstructions),
    logger: FAST_MCP_LOGGER,
    authenticate: httpOriginPolicy.authenticate,
    // Appium MCP will not allow client to ask the local workspace/project folders.
    roots: {
      enabled: false,
    },
  });
  wrapTransportStart(server, httpOriginPolicy.cors);

  prepareRegistry?.(server);
  installPolicy(server, policy);
  try {
    await initializeOpenTelemetry();
    installTelemetryWrappers(server);
  } catch (error) {
    log.error('Failed to initialize OpenTelemetry, telemetry will not be available:', error);
  }

  // -------------------------------------------------------------------------
  // 1. Install plugin hooks BEFORE registering any tools so that every built-in
  //    and plugin tool is wrapped with beforeCall / afterCall.
  // -------------------------------------------------------------------------
  const manager = new PluginManager(server);
  if (plugins.length > 0) {
    manager.register(plugins);
    server.options.instructions = serverInstructions(manager.interactionInstructions, additionalInstructions);
  }

  // -------------------------------------------------------------------------
  // 2. Register built-in Appium MCP resources and tools.
  // -------------------------------------------------------------------------
  registerResources(server);
  registerTools(server);

  // -------------------------------------------------------------------------
  // 3. Register plugin capabilities after built-ins. FastMCP replaces tools by
  //    name, so plugin tools can intentionally override built-in tools.
  // -------------------------------------------------------------------------
  manager.registerPluginCapabilities();

  // -------------------------------------------------------------------------
  // 4. Initialize plugins (after all tools are registered so plugins can look
  //    up built-in tools via the PluginContext if needed).
  // -------------------------------------------------------------------------
  let activeClientCount = 0;
  let pluginInitialized = false;

  // Track plugin initialization and destruction promises to avoid race conditions
  // when clients connect/disconnect in quick succession.
  let pluginInitializePromise: Promise<void> | null = null;
  let pluginDestroyPromise: Promise<void> | null = null;

  /**
   * To avoid unnecessary plugin initialization and destruction when clients connect and disconnect,
   * we lazily initialize plugins on the first client connection, and only destroy plugins
   * after the last client disconnects.
   * @returns
   */
  const ensurePluginsInitialized = async (): Promise<void> => {
    if (plugins.length === 0) {
      return;
    }

    if (pluginDestroyPromise != null) {
      await pluginDestroyPromise;
    }

    if (pluginInitialized) {
      return;
    }

    pluginInitializePromise ??= (async () => {
      try {
        await manager.initialize();
        pluginInitialized = true;
      } finally {
        pluginInitializePromise = null;
      }
    })();

    await pluginInitializePromise;
  };

  /**
   * Destroys plugins only if there are no active clients and plugins have been initialized.
   * @returns
   */
  const destroyPluginsIfIdle = async (): Promise<void> => {
    if (plugins.length === 0) {
      return;
    }

    if (pluginInitializePromise != null) {
      await pluginInitializePromise;
    }

    if (activeClientCount > 0 || !pluginInitialized) {
      return;
    }

    pluginDestroyPromise ??= (async () => {
      try {
        await manager.destroy();
        pluginInitialized = false;
      } finally {
        pluginDestroyPromise = null;
      }
    })();

    await pluginDestroyPromise;
  };

  // -------------------------------------------------------------------------
  // 5. Wire connect / disconnect lifecycle events.
  // -------------------------------------------------------------------------
  server.on('connect', async (event) => {
    log.info('Client connected:', event.session);
    activeClientCount += 1;

    // Lazy plugin initialization on first connection.
    await ensurePluginsInitialized();
  });

  server.on('disconnect', async (event) => {
    log.info('Client disconnected:', event.session);
    activeClientCount = Math.max(0, activeClientCount - 1);

    if (activeClientCount > 0) {
      return;
    }

    const policy = disconnectSessionPolicyFromEnv();
    const ownedSessions = listSessions().filter((session) => session.ownership === 'owned');

    if (ownedSessions.length > 0 && policy === 'skip') {
      log.info(
        `${ownedSessions.length} owned session(s) retained after MCP disconnect (APPIUM_MCP_ON_CLIENT_DISCONNECT=skip).`,
      );
    } else if (ownedSessions.length > 0) {
      try {
        log.info(`${ownedSessions.length} owned session(s) detected on disconnect, cleaning up...`);
        const deletedCount = await safeDeleteAllSessions();
        log.info(`${deletedCount} session(s) cleaned up successfully on disconnect.`);
      } catch (error) {
        log.error('Error cleaning up session on disconnect:', error);
      }
    }

    // Destroy plugins when the last MCP client disconnects.
    await destroyPluginsIfIdle();
  });

  return server;
}

function wrapTransportStart(server: FastMCP, cors: ReturnType<typeof createHttpOriginPolicy>['cors']): void {
  const originalStart = server.start.bind(server);
  server.start = (async (startOptions) => {
    if ((startOptions?.transportType ?? TRANSPORT_TYPES.stdio) === TRANSPORT_TYPES.stdio) {
      configureStdioTransportLogging();
    }
    if (startOptions?.transportType === TRANSPORT_TYPES.httpStream) {
      return originalStart({
        ...startOptions,
        httpStream: {...DEFAULT_HTTP_STREAM_OPTIONS, ...startOptions.httpStream, cors},
      });
    }
    return originalStart(startOptions);
  }) as FastMCP['start'];
}

function disconnectSessionPolicyFromEnv(): DisconnectSessionPolicy {
  const raw = process.env.APPIUM_MCP_ON_CLIENT_DISCONNECT?.trim().toLowerCase();
  if (raw === 'skip') {
    return 'skip';
  }
  if (raw !== 'delete_all') {
    log.warn(`APPIUM_MCP_ON_CLIENT_DISCONNECT="${raw}" is not recognized; defaulting to delete_all`);
  }
  return 'delete_all';
}
