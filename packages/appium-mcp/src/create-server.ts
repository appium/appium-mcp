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
import {log, configureStdioTransportLogging} from './logger.js';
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
import {installSecrets, withSecretMasking} from './utils/secret-masking.js';
import {loadSecretsFromEnv, secretNames, type Secrets} from './utils/secrets.js';
import type {MaskText} from './utils/sensitive.js';

const SERVER_VERSION = pkg.version as `${number}.${number}.${number}`;

const DEFAULT_INTERACTION_INSTRUCTIONS =
  '- Use appium_gesture for taps and drags; when something is off-screen, use action=scroll_to_element instead of spamming appium_find_element alone.';

function serverInstructions(secrets: Secrets, interaction = DEFAULT_INTERACTION_INSTRUCTIONS, additional?: string) {
  return [
    'Appium mobile automation through MCP. Defaults that avoid broken flows:',
    '- Use an active driver session. To create one locally, use select_device if available, then appium_session_management (action=create). Attach to a remote session when the user supplies a server URL.',
    '- Call only tools this server actually registers (appium_find_element, appium_gesture, appium_session_management, etc.); do not invent tool names or aliases.',
    '- Prefer stable locators: accessibility id and id before long xpath; use xpath only when nothing else works.',
    interaction,
    secrets.length > 0 &&
      `- To type a secret, pass {{secret:NAME}} as the entire text. Available: ${secretNames(secrets).join(', ')}.`,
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
  /** Allow serial reuse of owned Android sessions on a private stdio transport. */
  localTasks?: boolean;
  /** Synchronous, server-local text filter for tool results, thrown messages and tool invocation logs.
   * Does not configure driver logs or modify tool inputs. */
  maskToolText?: MaskText;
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

// Internal contract shared by the CLI and the experimental server. A plugin
// resolved from the caller's project can use a different copy of this package.
export const prepareToolCatalog = Symbol.for('appium-mcp.prepareToolCatalog');
export type PublishTools = (names: readonly string[]) => void;
type CatalogPlugin = AppiumMcpPlugin & {
  [prepareToolCatalog](tools: readonly {name: string}[], publish: PublishTools): void;
};

/** Capture only registrations that pass policy. The profile selects names,
 * never raw tool implementations or the underlying server. */
function captureCatalog(server: FastMCP, plugins: AppiumMcpPlugin[]) {
  const profile = plugins.find((plugin): plugin is CatalogPlugin => prepareToolCatalog in plugin);
  if (!profile) {
    return;
  }
  if (plugins.filter((plugin) => plugin.name === profile.name || prepareToolCatalog in plugin).length > 1) {
    throw new Error('Use only one agent profile per server.');
  }
  type RegisteredTool = Parameters<FastMCP['addTool']>[0];
  const catalog = new Map<string, RegisteredTool>();
  const publish = server.addTools.bind(server);
  server.addTool = ((tool: RegisteredTool) => {
    catalog.delete(tool.name);
    catalog.set(tool.name, tool);
  }) as FastMCP['addTool'];

  return () => {
    const tools = [...catalog.values()];
    let active: RegisteredTool[] = [];
    profile[prepareToolCatalog](
      tools.map(({name}) => ({name})),
      (names) => {
        const visible = new Set(names);
        const selected = tools.filter(({name}) => visible.has(name));
        if (!selected.length) {
          throw new Error('No tools available for the requested agent mode');
        }
        if (selected.length === active.length && selected.every((tool, i) => tool === active[i])) {
          return;
        }
        // Publish once, preserving existing access checks and execution wrappers.
        publish(tools.map((tool) => (visible.has(tool.name) ? tool : {...tool, canAccess: () => false})));
        active = selected;
      },
    );
  };
}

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
  validateConnectionPolicyEnv();
  const secrets = await loadSecretsFromEnv();
  const maskToolText = withSecretMasking(secrets, options.maskToolText);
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
    instructions: serverInstructions(secrets, undefined, additionalInstructions),
    logger: FAST_MCP_LOGGER,
    authenticate: httpOriginPolicy.authenticate,
    // Appium MCP will not allow client to ask the local workspace/project folders.
    roots: {
      enabled: false,
    },
  });
  wrapTransportStart(server, httpOriginPolicy.cors, options.localTasks);

  const publishCatalog = captureCatalog(server, plugins);
  installPolicy(server, policy);
  try {
    await initializeOpenTelemetry();
    installTelemetryWrappers(server);
  } catch (error) {
    log.error('Failed to initialize OpenTelemetry, telemetry will not be available:', error);
  }

  installSecrets(server, secrets);

  // -------------------------------------------------------------------------
  // 1. Install plugin hooks BEFORE registering any tools so that every built-in
  //    and plugin tool is wrapped with beforeCall / afterCall.
  // -------------------------------------------------------------------------
  const manager = new PluginManager(server, maskToolText);
  if (plugins.length > 0 || maskToolText) {
    manager.register(plugins);
    server.options.instructions = serverInstructions(secrets, manager.interactionInstructions, additionalInstructions);
  }

  // -------------------------------------------------------------------------
  // 2. Register built-in Appium MCP resources and tools.
  // -------------------------------------------------------------------------
  registerResources(server);
  registerTools(server, options.localTasks, maskToolText);

  // -------------------------------------------------------------------------
  // 3. Register plugin capabilities after built-ins. FastMCP replaces tools by
  //    name, so plugin tools can intentionally override built-in tools.
  // -------------------------------------------------------------------------
  manager.registerPluginCapabilities();
  publishCatalog?.();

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

function wrapTransportStart(
  server: FastMCP,
  cors: ReturnType<typeof createHttpOriginPolicy>['cors'],
  localTasks = false,
): void {
  const originalStart = server.start.bind(server);
  server.start = (async (startOptions) => {
    if ((startOptions?.transportType ?? TRANSPORT_TYPES.stdio) === TRANSPORT_TYPES.stdio) {
      configureStdioTransportLogging();
    } else if (localTasks) {
      throw new Error('Local task reuse requires a private stdio transport');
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
