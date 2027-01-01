/**
 * Plugin system for Appium MCP.
 *
 * This module defines the `AppiumMcpPlugin` interface and related types, as well
 * as the `PluginManager` class which handles plugin registration, lifecycle, and
 * tool call interception.
 */

import {
  AudioContentSchema,
  EmbeddedResourceSchema,
  ImageContentSchema,
  ResourceLinkSchema,
  TextContentSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type {ContentResult, FastMCP, FastMCPSessionAuth, Tool, ToolParameters} from 'fastmcp';
import {z} from 'zod';

import {runWithToolAdapter} from './drivers/observation.js';
import {log} from './logger.js';
import {installPolicy} from './policy.js';
import {getDriver, getSessionId, getSessionInfo, listSessions} from './session-store.js';
import type {DriverInstance, SessionInfo} from './session-store.js';
import registerTools from './tools/index.js';
import {maskToolResult, toolErrorMessage, type MaskText} from './utils/sensitive.js';

const CORE_SOURCE = 'appium-mcp core';

/**
 * Context passed to plugin lifecycle methods.
 *
 * This is intentionally smaller than the underlying FastMCP server. Plugins
 * should use `McpRegistry` during `register()` for MCP capabilities and
 * `AppiumMcpCore` for Appium MCP state.
 */
export interface PluginContext {
  readonly core: AppiumMcpCore;
  readonly plugins: ReadonlyMap<string, AppiumMcpPlugin>;
}

/**
 * Session helpers available to call hooks.
 */
export interface PluginSessionContext {
  getSessionInfo(sessionId?: string): SessionInfo | null;
  getSessionId(): string | null;
  getDriver(sessionId?: string): DriverInstance | null;
  listSessions(): ReturnType<typeof listSessions>;
}

/**
 * Context passed to `beforeCall` and `afterCall` for each MCP tool execution.
 */
export interface ToolCallContext {
  readonly toolName: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly session: PluginSessionContext;
}

/**
 * Tool result shape plugins may return to short-circuit or modify a tool call.
 */
export interface ToolCallResult {
  isError: boolean;
  content: ContentResult['content'];
  structuredContent?: ContentResult['structuredContent'];
  _meta?: ContentResult['_meta'];
}

/**
 * Extension point for composing app-specific behavior into Appium MCP.
 */
export interface AppiumMcpPlugin {
  /**
   * Unique plugin identifier within a server instance.
   *
   * Duplicate plugin names are skipped with a warning, so prefer stable
   * package-style or organization-prefixed names. This differs from MCP tool
   * names: FastMCP replaces an existing tool when another tool is registered
   * with the same name.
   */
  readonly name: string;
  readonly version: string;
  /** Overrides the default UI interaction guidance. The first registered plugin supplying it wins. */
  getInteractionInstructions?(): string;
  /** Experimental. Further restrict tool registration on this server using its allowlist policy semantics. */
  getToolAllowlist?(): readonly RegExp[];
  initialize?(ctx: PluginContext): Promise<void>;
  register?(registry: McpRegistry, core: AppiumMcpCore): void;
  /**
   * Tool-only hook. Prompts, resources, and resource templates are registered
   * through FastMCP but are not wrapped by plugin call hooks.
   */
  beforeCall?(ctx: ToolCallContext): Promise<ToolCallResult | void>;
  /**
   * Tool-only hook. Prompts, resources, and resource templates are registered
   * through FastMCP but are not wrapped by plugin call hooks.
   * Return void to preserve the result, or a complete replacement. Spread
   * result when editing content to retain structuredContent and _meta.
   */
  afterCall?(ctx: ToolCallContext, result: ToolCallResult): Promise<ToolCallResult | void>;
  destroy?(): Promise<void>;
}

export type VerificationDuplicateKind = 'plugin' | 'tool';

export interface VerificationEntry {
  name: string;
  source: string;
}

export interface VerificationDuplicate {
  kind: VerificationDuplicateKind;
  name: string;
  entries: VerificationEntry[];
}

export interface VerificationError {
  source: string;
  message: string;
}

export interface VerificationReport {
  ok: boolean;
  pluginCount: number;
  toolCount: number;
  duplicates: VerificationDuplicate[];
  errors: VerificationError[];
}

export interface VerifyAppiumMcpNamesOptions {
  plugins?: AppiumMcpPlugin[];
  errors?: VerificationError[];
}

type AddToolParam = Parameters<FastMCP['addTool']>[0];

type AddToolsParam = Parameters<FastMCP['addTools']>[0];

type AddPromptParam = Parameters<FastMCP['addPrompt']>[0];

type AddResourceParam = Parameters<FastMCP['addResource']>[0];

type AddResourceTemplateParam = Parameters<FastMCP['addResourceTemplate']>[0];

type VerificationToolDef = {
  name: string;
};

type CapabilityCollector = {
  addTool(toolDef: VerificationToolDef): void;
  addPrompt(promptDef: unknown): void;
  addResource(resourceDef: unknown): void;
  addResourceTemplate(resourceTemplateDef: unknown): void;
};

export class McpRegistry {
  constructor(private readonly server: FastMCP) {}

  /**
   * Register one MCP tool. Tool calls are wrapped by plugin call hooks.
   *
   * Delegates to FastMCP `addTool`. If a tool with the same name was already
   * registered, FastMCP replaces the earlier tool with this definition.
   *
   * @see https://github.com/punkpeye/fastmcp#tools
   */
  addTool(def: AddToolParam): void {
    this.server.addTool(def);
  }

  /**
   * Register multiple MCP tools.
   *
   * Delegates to FastMCP `addTool` for each definition.
   * Duplicate tool names are therefore last-registration-wins.
   *
   * @see https://github.com/punkpeye/fastmcp#tools
   */
  addTools(defs: AddToolParam[]): void {
    for (const def of defs) {
      this.addTool(def);
    }
  }

  /**
   * Register one MCP prompt.
   *
   * Delegates to FastMCP `addPrompt`.
   *
   * @see https://github.com/punkpeye/fastmcp#prompts
   */
  addPrompt(prompt: AddPromptParam): void {
    this.server.addPrompt(prompt);
  }

  /**
   * Register multiple MCP prompts.
   *
   * Delegates to FastMCP `addPrompt` for each definition.
   *
   * @see https://github.com/punkpeye/fastmcp#prompts
   */
  addPrompts(prompts: AddPromptParam[]): void {
    for (const prompt of prompts) {
      this.addPrompt(prompt);
    }
  }

  /**
   * Register one MCP resource.
   *
   * Delegates to FastMCP `addResource`.
   *
   * @see https://github.com/punkpeye/fastmcp#resources
   */
  addResource(resource: AddResourceParam): void {
    this.server.addResource(resource);
  }

  /**
   * Register multiple MCP resources.
   *
   * Delegates to FastMCP `addResource` for each definition.
   *
   * @see https://github.com/punkpeye/fastmcp#resources
   */
  addResources(resources: AddResourceParam[]): void {
    for (const resource of resources) {
      this.addResource(resource);
    }
  }

  /**
   * Register one MCP resource template.
   *
   * Delegates to FastMCP `addResourceTemplate`.
   *
   * @see https://github.com/punkpeye/fastmcp#resource-templates
   */
  addResourceTemplate(resourceTemplate: AddResourceTemplateParam): void {
    this.server.addResourceTemplate(resourceTemplate);
  }

  /**
   * Register multiple MCP resource templates.
   *
   * Delegates to FastMCP `addResourceTemplate` for each definition.
   *
   * @see https://github.com/punkpeye/fastmcp#resource-templates
   */
  addResourceTemplates(resourceTemplates: AddResourceTemplateParam[]): void {
    for (const resourceTemplate of resourceTemplates) {
      this.addResourceTemplate(resourceTemplate);
    }
  }
}

/**
 * Safe Appium MCP primitives exposed to plugins.
 */
export class AppiumMcpCore {
  /**
   * Return the currently active Appium session id, if one exists.
   */
  getSessionId(): string | null {
    return getSessionId();
  }

  /**
   * Return metadata for a specific session, or the active session if `sessionId` is not provided.
   */
  getSessionInfo(sessionId?: string): SessionInfo | null {
    return getSessionInfo(sessionId);
  }

  /**
   * Return the active driver, or a driver for a specific Appium session id.
   */
  getDriver(sessionId?: string): DriverInstance | null {
    return getDriver(sessionId);
  }

  /**
   * Return metadata for all Appium sessions tracked by this server.
   */
  listSessions(): ReturnType<typeof listSessions> {
    return listSessions();
  }
}

export class PluginManager {
  private readonly pluginMap = new Map<string, AppiumMcpPlugin>();
  private readonly server: FastMCP;
  private readonly core: AppiumMcpCore;
  private readonly capabilityPluginNames = new Set<string>();
  private addToolInterceptorInstalled = false;

  constructor(
    server: FastMCP,
    private readonly maskToolText?: MaskText,
  ) {
    this.server = server;
    this.core = new AppiumMcpCore();
  }

  register(plugins: AppiumMcpPlugin[]): void {
    for (const plugin of plugins) {
      if (this.pluginMap.has(plugin.name)) {
        log.warn(`[PluginManager] Duplicate plugin name "${plugin.name}" – skipping.`);
        continue;
      }
      if (plugin.getToolAllowlist) {
        installPolicy(this.server, {allowTools: plugin.getToolAllowlist()});
      }
      this.pluginMap.set(plugin.name, plugin);
      log.info(`[PluginManager] Registered plugin "${plugin.name}" v${plugin.version}`);
    }
    this.installAddToolInterceptor();
  }

  get interactionInstructions(): string | undefined {
    return Array.from(this.pluginMap.values())
      .find((plugin) => plugin.getInteractionInstructions)
      ?.getInteractionInstructions?.();
  }

  registerPluginCapabilities(): void {
    const registry = new McpRegistry(this.server);
    for (const plugin of this.pluginMap.values()) {
      if (this.capabilityPluginNames.has(plugin.name)) {
        log.warn(`[PluginManager] Duplicate plugin name "${plugin.name}" – skipping.`);
        continue;
      }
      this.capabilityPluginNames.add(plugin.name);

      if (typeof plugin.register === 'function') {
        plugin.register(registry, this.core);
      }
    }
  }

  async initialize(): Promise<void> {
    const ctx: PluginContext = {
      core: this.core,
      plugins: this.pluginMap as ReadonlyMap<string, AppiumMcpPlugin>,
    };
    for (const plugin of this.pluginMap.values()) {
      if (typeof plugin.initialize === 'function') {
        await plugin.initialize(ctx);
      }
    }
  }

  async destroy(): Promise<void> {
    for (const plugin of Array.from(this.pluginMap.values()).reverse()) {
      if (typeof plugin.destroy === 'function') {
        await plugin.destroy();
      }
    }
  }

  private installAddToolInterceptor(): void {
    if (this.addToolInterceptorInstalled) {
      return;
    }
    this.addToolInterceptorInstalled = true;

    const originalAddTool = this.server.addTool.bind(this.server) as FastMCP['addTool'];

    this.server.addTool = (<Params extends ToolParameters>(toolDef: Tool<FastMCPSessionAuth, Params>): void => {
      type Execute = Tool<FastMCPSessionAuth, Params>['execute'];
      const runHooks = async (args: Parameters<Execute>[0], mcpCtx: Parameters<Execute>[1]): Promise<HookOutput> => {
        const sessionCtx: PluginSessionContext = {
          getSessionId: () => getSessionId(),
          getSessionInfo: (sessionId?: string) => getSessionInfo(sessionId),
          getDriver: (sessionId?: string) => getDriver(sessionId),
          listSessions,
        };

        const toolCtx: ToolCallContext = {
          toolName: toolDef.name,
          args: (args || {}) as Record<string, unknown>,
          session: sessionCtx,
        };

        for (const plugin of this.pluginMap.values()) {
          if (typeof plugin.beforeCall !== 'function') {
            continue;
          }
          const override = await plugin.beforeCall(toolCtx);
          if (override != null) {
            return {result: override};
          }
        }

        const rawResult = await runWithToolAdapter(toolCtx, () => toolDef.execute(args, mcpCtx));
        const output = normalizeToolResult(rawResult, toolDef.outputSchema !== undefined);

        for (const plugin of this.pluginMap.values()) {
          if (typeof plugin.afterCall !== 'function') {
            continue;
          }
          const modified = await plugin.afterCall(toolCtx, output.result);
          if (modified != null) {
            output.result = modified;
          }
        }

        return output;
      };

      const mask = this.maskToolText;
      return originalAddTool({
        ...toolDef,
        execute: async (args, ctx) => {
          let output: HookOutput;
          try {
            output = await runHooks(args, ctx);
          } catch (err) {
            if (!mask) {
              throw err;
            }
            // oxlint-disable-next-line preserve-caught-error -- the original stack and cause may contain secrets
            throw new Error(toolErrorMessage(err, mask));
          }
          if (!mask) {
            return output.result;
          }
          try {
            return maskToolResult(output.result, mask, output.generatedText);
          } catch {
            throw new Error('Could not mask tool result.');
          }
        },
      });
    }) as FastMCP['addTool'];

    // Keep batch tool registration on the same hook-wrapped path as addTool.
    this.server.addTools = ((toolDefs: AddToolsParam): void => {
      for (const toolDef of toolDefs) {
        this.server.addTool(toolDef);
      }
    }) as FastMCP['addTools'];
  }
}

interface HookOutput {
  result: ToolCallResult;
  generatedText?: string;
}

// FastMCP 4 accepts raw output-schema objects with a field named content.
// Only actual MCP envelopes can exempt binary payloads from text masking.
const toolEnvelope = z.strictObject({
  _meta: z.record(z.string(), z.unknown()).optional(),
  isError: z.boolean().optional(),
  structuredContent: z.record(z.string(), z.unknown()).optional(),
  content: z.array(
    z.discriminatedUnion('type', [
      TextContentSchema.strict(),
      ImageContentSchema.extend({data: z.base64()}).strict(),
      AudioContentSchema.extend({data: z.base64()}).strict(),
      EmbeddedResourceSchema.strict(),
      ResourceLinkSchema,
    ]),
  ),
});

function isToolEnvelope(value: unknown, hasOutputSchema: boolean): value is ContentResult {
  if (!value || typeof value !== 'object' || !('content' in value) || !Array.isArray(value.content)) {
    return false;
  }
  if (!hasOutputSchema) {
    return true;
  }
  // With an output schema a successful result must supply structuredContent.
  // A bare {content: [...]} may itself be the value the schema describes.
  if (
    !('structuredContent' in value && value.structuredContent !== undefined) &&
    !('isError' in value && value.isError === true)
  ) {
    return false;
  }
  return toolEnvelope.safeParse(value).success;
}

/** Track the generated JSON separately so hooks can reorder or replace text blocks. */
function normalizeToolResult(rawResult: unknown, hasOutputSchema: boolean): HookOutput {
  if (rawResult == null) {
    return {result: {content: [], isError: false}};
  }
  if (typeof rawResult === 'string') {
    return {result: {content: [{type: 'text', text: rawResult}], isError: false}};
  }
  if (isToolEnvelope(rawResult, hasOutputSchema)) {
    return {result: {...rawResult, isError: rawResult.isError ?? false}};
  }
  // FastMCP interprets raw output-schema data before considering a single block.
  if (hasOutputSchema) {
    const generatedText = JSON.stringify(rawResult);
    return {
      generatedText,
      result: {
        content: [{type: 'text', text: generatedText}],
        structuredContent: rawResult as Record<string, unknown>,
        isError: false,
      },
    };
  }
  if (typeof rawResult === 'object' && 'type' in rawResult) {
    return {result: {content: [rawResult as ContentResult['content'][number]], isError: false}};
  }
  // Leave invalid results for FastMCP to reject rather than inventing content.
  const result = rawResult as ContentResult;
  return {result: {...result, isError: result.isError ?? false}};
}

/**
 * Verify that plugin and tool names are unique across a set of plugins
 * and report any duplicates or registration errors.
 * @param options - Options for verification, including the list of plugins and any pre-existing errors.
 * @returns A report detailing any duplicates or errors found during verification.
 */
export function verifyAppiumMcpNames(options: VerifyAppiumMcpNamesOptions = {}): VerificationReport {
  const plugins = options.plugins ?? [];
  const errors = [...(options.errors ?? [])];
  const duplicates: VerificationDuplicate[] = [];
  const toolEntries: VerificationEntry[] = [];
  let currentSource = CORE_SOURCE;

  const collector: CapabilityCollector = {
    addTool(toolDef: VerificationToolDef) {
      toolEntries.push({
        name: toolDef.name,
        source: currentSource,
      });
    },
    addPrompt() {},
    addResource() {},
    addResourceTemplate() {},
  };

  const pluginEntries = plugins.map((plugin) => ({
    name: plugin.name,
    source: `plugin:${plugin.name}@${plugin.version}`,
  }));
  duplicates.push(...findDuplicates('plugin', pluginEntries));

  const seenPluginNames = new Set<string>();
  const registry = new McpRegistry(collector as never);
  const core = new AppiumMcpCore();

  currentSource = CORE_SOURCE;
  try {
    withSuppressedRegistrationLogs(() => registerTools(collector as never));
  } catch (err: unknown) {
    errors.push({
      source: currentSource,
      message: errorMessage(err),
    });
  }

  for (const plugin of plugins) {
    if (seenPluginNames.has(plugin.name)) {
      continue;
    }
    seenPluginNames.add(plugin.name);
    if (typeof plugin.register !== 'function') {
      continue;
    }
    currentSource = `plugin:${plugin.name}`;
    try {
      plugin.register(registry, core);
    } catch (err: unknown) {
      errors.push({
        source: currentSource,
        message: errorMessage(err),
      });
    }
  }
  duplicates.push(...findDuplicates('tool', toolEntries));

  return {
    ok: duplicates.length === 0 && errors.length === 0,
    pluginCount: new Set(pluginEntries.map((entry) => entry.name)).size,
    toolCount: toolEntries.length,
    duplicates,
    errors,
  };
}

export function formatVerificationReport(report: VerificationReport): string {
  const lines = [`Checked ${report.pluginCount} plugin name(s) and ${report.toolCount} tool name(s).`];

  if (report.ok) {
    lines.push('No duplicate plugin or tool names found.');
    return lines.join('\n');
  }

  if (report.duplicates.length > 0) {
    lines.push('Duplicate names found:');
    for (const duplicate of report.duplicates) {
      const sources = duplicate.entries.map((entry) => `    - ${entry.source}`).join('\n');
      lines.push(`  ${duplicate.kind}: ${duplicate.name}\n${sources}`);
    }
  }

  if (report.errors.length > 0) {
    lines.push('Registration/load errors found:');
    for (const error of report.errors) {
      lines.push(`  ${error.source}: ${error.message}`);
    }
  }

  return lines.join('\n');
}

function withSuppressedRegistrationLogs(fn: () => void): void {
  const mutableLog = log as typeof log & {info: (...args: unknown[]) => void};
  const originalInfo = mutableLog.info;
  mutableLog.info = () => {};
  try {
    fn();
  } finally {
    mutableLog.info = originalInfo;
  }
}

function findDuplicates(kind: VerificationDuplicateKind, entries: VerificationEntry[]): VerificationDuplicate[] {
  const byName = new Map<string, VerificationEntry[]>();
  for (const entry of entries) {
    const existing = byName.get(entry.name) ?? [];
    existing.push(entry);
    byName.set(entry.name, existing);
  }

  return Array.from(byName.entries())
    .filter(([, duplicateEntries]) => duplicateEntries.length > 1)
    .map(([name, duplicateEntries]) => ({
      kind,
      name,
      entries: duplicateEntries,
    }));
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}
