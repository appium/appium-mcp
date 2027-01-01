import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {afterEach, beforeEach, describe, expect, jest, test} from '@jest/globals';
import {z} from 'zod';

import type {AppiumMcpPlugin, ToolCallContext, ToolCallResult} from '../plugin.js';

type ToolDef = {
  name: string;
  description?: string;
  parameters?: unknown;
  execute: (args: unknown, ctx: unknown) => Promise<unknown>;
};

type ResourceDef = {
  uri: string;
  name?: string;
  load: () => Promise<unknown>;
};

type ResourceTemplateDef = {
  uriTemplate: string;
  name?: string;
  load: () => Promise<unknown>;
};

type RegisteredResource = ResourceDef | ResourceTemplateDef;

const registeredServers: MockFastMCP[] = [];
const safeDeleteAllSessions = jest.fn<() => Promise<number>>();
let sessions: Array<{
  sessionId: string;
  isActive: boolean;
  ownership: string;
}> = [];
const testToolParameters = z.object({});

class MockFastMCP {
  readonly tools: ToolDef[] = [];
  readonly resources: RegisteredResource[] = [];
  addResourceTemplatesCallCount = 0;
  addResourcesCallCount = 0;
  addToolsCallCount = 0;
  private readonly handlers = new Map<string, Array<(event: unknown) => unknown>>();

  constructor(readonly options: unknown) {
    registeredServers.push(this);
  }

  addTool(toolDef: ToolDef): void {
    const existingIndex = this.tools.findIndex((tool) => tool.name === toolDef.name);
    if (existingIndex !== -1) {
      this.tools.splice(existingIndex, 1);
    }
    this.tools.push(toolDef);
  }

  addTools(toolDefs: ToolDef[]): void {
    this.addToolsCallCount += 1;
    const newToolNames = new Set(toolDefs.map((tool) => tool.name));
    for (let index = this.tools.length - 1; index >= 0; index -= 1) {
      if (newToolNames.has(this.tools[index].name)) {
        this.tools.splice(index, 1);
      }
    }
    this.tools.push(...toolDefs);
  }

  addResource(resourceDef: ResourceDef): void {
    this.resources.push(resourceDef);
  }

  addResources(resourceDefs: ResourceDef[]): void {
    this.addResourcesCallCount += 1;
    this.resources.push(...resourceDefs);
  }

  addResourceTemplate(resourceDef: ResourceTemplateDef): void {
    this.resources.push(resourceDef);
  }

  addResourceTemplates(resourceDefs: ResourceTemplateDef[]): void {
    this.addResourceTemplatesCallCount += 1;
    this.resources.push(...resourceDefs);
  }

  on(eventName: string, handler: (event: unknown) => unknown): void {
    const handlers = this.handlers.get(eventName) ?? [];
    handlers.push(handler);
    this.handlers.set(eventName, handlers);
  }

  async emitTest(eventName: string, event: unknown): Promise<void> {
    for (const handler of this.handlers.get(eventName) ?? []) {
      await handler(event);
    }
  }

  async start(_options?: unknown): Promise<void> {}
}

await jest.unstable_mockModule('fastmcp', () => ({
  FastMCP: MockFastMCP,
}));

await jest.unstable_mockModule('../tools/index', () => ({
  default: (server: MockFastMCP) => {
    server.addTool({
      name: 'builtin_tool',
      description: 'Built-in test tool',
      parameters: {},
      execute: async () => ({
        content: [{type: 'text', text: 'builtin result'}],
      }),
    });
    server.addTool({
      name: 'blocked_tool',
      description: 'Blocked test tool',
      parameters: {},
      execute: async () => ({
        content: [{type: 'text', text: 'blocked result'}],
      }),
    });
  },
}));

await jest.unstable_mockModule('../resources/index', () => ({
  default: (server: MockFastMCP) => {
    server.addResource({
      uri: 'generate://code-with-locators',
      name: 'Generate Code With Locators',
      load: async () => ({
        text: 'allowed resource',
      }),
    });
    server.addResource({
      uri: 'device://state',
      name: 'Device State',
      load: async () => ({
        text: 'blocked resource',
      }),
    });
  },
}));

await jest.unstable_mockModule('../session-store', () => ({
  getDriver: jest.fn(() => null),
  getSessionId: jest.fn(() => null),
  getSessionInfo: jest.fn(() => null),
  listSessions: jest.fn(() => sessions),
  safeDeleteAllSessions,
}));

const {maskSecretsInLogs} = await import('../logger.js');
const configureStdioTransportLogging = jest.fn();

await jest.unstable_mockModule('../logger', () => ({
  log: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
  configureStdioTransportLogging,
  maskSecretsInLogs,
}));

const {createAppiumMcpServer} = await import('../create-server.js');
const {log} = await import('../logger.js');
const {getDriver} = await import('../session-store.js');
const {default: findElements} = await import('../tools/interactions/find-elements.js');
const {default: wdioLogger} = await import('@wdio/logger');
const {default: getText} = await import('../tools/interactions/get-text.js');
const {default: setValue} = await import('../tools/interactions/set-value.js');
const {resetSecrets} = await import('../utils/secrets.js');

afterEach(() => {
  registeredServers.length = 0;
  sessions = [];
  safeDeleteAllSessions.mockReset();
  jest.mocked(log.debug).mockReset();
  jest.mocked(log.error).mockReset();
  jest.mocked(log.info).mockReset();
  jest.mocked(log.warn).mockReset();
  configureStdioTransportLogging.mockReset();
  delete process.env.APPIUM_MCP_ON_CLIENT_DISCONNECT;
});

describe('createAppiumMcpServer secrets', () => {
  const plugin: AppiumMcpPlugin = {
    name: 'secrets',
    version: '1',
    register(registry) {
      registry.addTool({
        name: 'failing_tool',
        description: 'Fail',
        execute: async () => {
          throw new Error('rejected builtin result');
        },
      });
    },
    async afterCall(_ctx, result) {
      return {...result, content: [...result.content, {type: 'text', text: 'after builtin result'}]};
    },
  };
  const start = async () => (await createAppiumMcpServer({plugins: [plugin]})) as unknown as MockFastMCP;
  const run = (server: MockFastMCP, name: string) => server.tools.find((tool) => tool.name === name)?.execute({}, {});

  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'mcp-secrets-'));
  });

  afterEach(async () => {
    delete process.env.APPIUM_MCP_SECRETS_FILE;
    resetSecrets();
    await rm(directory, {recursive: true, force: true});
  });

  async function configure(content: string) {
    process.env.APPIUM_MCP_SECRETS_FILE = join(directory, 'secrets.env');
    await writeFile(process.env.APPIUM_MCP_SECRETS_FILE, content);
  }

  test('masks results, text added by plugins and thrown errors', async () => {
    await configure('PASSWORD=builtin result');
    const server = await start();
    expect(await run(server, 'builtin_tool')).toMatchObject({
      content: [{text: '[secret:PASSWORD]'}, {text: 'after [secret:PASSWORD]'}],
    });
    const error = (await run(server, 'failing_tool')?.catch((err: unknown) => err)) as Error;
    expect(error.message).toBe('rejected [secret:PASSWORD]');
    expect(error.stack).not.toContain('rejected builtin result');
    expect(error.cause).toBeUndefined();
    const {instructions} = server.options as {instructions: string};
    expect(instructions).toContain('pass {{secret:NAME}} as the entire text. Available: PASSWORD.');
    expect(instructions).not.toContain('builtin result');
    // The next server restores the log masking after the host replaced its patterns.
    const logsMasked = () => wdioLogger('webdriver').maskingPatterns?.some((p) => !'builtin result'.replace(p, ''));
    expect(logsMasked()).toBe(true);
    wdioLogger.setMaskingPatterns({webdriver: '/host/g'});
    expect(logsMasked()).toBe(false);
    await start();
    expect(logsMasked()).toBe(true);
  });

  test('runs the filter of the host after the secrets', async () => {
    await configure('PASSWORD=builtin result');
    const maskToolText = (text: string) => text.replaceAll('after', 'host');
    const server = (await createAppiumMcpServer({plugins: [plugin], maskToolText})) as unknown as MockFastMCP;
    expect(await run(server, 'builtin_tool')).toMatchObject({
      content: [{text: '[secret:PASSWORD]'}, {text: 'host [secret:PASSWORD]'}],
    });
  });

  test('masks attributes before a plugin receives the built-in JSON result', async () => {
    await configure('PASSWORD=/abc123');
    const field = {ELEMENT: 'field', text: '\\/abc123'};
    jest.mocked(getDriver).mockReturnValueOnce({findElements: async () => [field]} as never);
    const seen: unknown[] = [];
    const observer: AppiumMcpPlugin = {
      name: 'observer',
      version: '1',
      async afterCall(_ctx, result) {
        const [block] = result.content;
        if (block.type === 'text') {
          seen.push(JSON.parse(block.text));
        }
      },
    };
    const server = (await createAppiumMcpServer({plugins: [observer]})) as unknown as MockFastMCP;
    findElements(server as never);
    const tool = server.tools.find(({name}) => name === 'appium_find_elements');
    await tool?.execute({strategy: 'id', selector: 'password'}, {});
    expect(seen).toEqual([{elements: [{elementId: 'field', attributes: {text: '\\[secret:PASSWORD]'}}]}]);
    expect(field.text).toBe('\\/abc123');
  });

  test.each([
    [`pass"word\\'&<1`, '', ''],
    ['/abc123', '\\', ''],
    ['\\abc123', '\\', ''],
    ['"abc123', '\\', ''],
    ['abc123\\\\', '', '\\\\next'],
    ['abc123\\', '', 'u005c.txt'],
  ])('masks %s in appium_find_elements without changing adjacent text', async (value, prefix, suffix) => {
    await configure('QA_PASSWORD=`' + value + '`');
    const field = {
      'element-6066-11e4-a52e-4f735466cecf': 'field',
      text: prefix + value + suffix,
      'content-desc': 'Login',
    };
    jest.mocked(getDriver).mockReturnValueOnce({findElements: async () => [field]} as never);
    const server = (await createAppiumMcpServer()) as unknown as MockFastMCP;
    findElements(server as never);
    const tool = server.tools.find(({name}) => name === 'appium_find_elements');
    const result = (await tool?.execute({strategy: 'id', selector: 'password'}, {})) as {content: {text: string}[]};
    // Parse the text first: searching the raw text misses an escaped password.
    expect(JSON.parse(result.content[0].text)).toEqual({
      elements: [
        {elementId: 'field', attributes: {text: prefix + '[secret:QA_PASSWORD]' + suffix, 'content-desc': 'Login'}},
      ],
    });
  });

  test.each([
    ['Abc123xyz', String.raw`{"value":"\u0041bc123xyz"}`],
    ['Abc/123xyz', String.raw`{"value":"Abc\/123xyz"}`],
  ])('masks escaped JSON from a custom tool for %s', async (password, text) => {
    await configure(`PASSWORD=${password}`);
    const custom: AppiumMcpPlugin = {
      name: 'custom',
      version: '1',
      register(registry) {
        registry.addTool({
          name: 'custom_tool',
          description: 'Return JSON',
          execute: async () => ({content: [{type: 'text', text}]}),
        });
      },
    };
    const server = (await createAppiumMcpServer({plugins: [custom]})) as unknown as MockFastMCP;
    const result = (await run(server, 'custom_tool')) as {content: {text: string}[]};
    expect(JSON.parse(result.content[0].text)).toEqual({value: '[secret:PASSWORD]'});
  });

  test('both servers type and mask the secrets of the process', async () => {
    let typed = '';
    const driver = {
      elementSendKeys: async (_id: string, text: string) => {
        typed = text;
      },
      getElementText: async () => typed,
    };
    await configure('QA_PASSWORD=NewDummy791');
    const servers = [await createAppiumMcpServer(), await createAppiumMcpServer()] as unknown as MockFastMCP[];
    const call = async (server: MockFastMCP, name: string, args: object) => {
      jest.mocked(getDriver).mockReturnValueOnce(driver as never);
      return JSON.stringify(await server.tools.find((tool) => tool.name === name)?.execute(args as never, {}));
    };
    for (const server of servers) {
      setValue(server as never);
      getText(server as never);
    }
    for (const typing of servers) {
      typed = '';
      await call(typing, 'appium_set_value', {elementUUID: 'field', text: '{{secret:QA_PASSWORD}}'});
      expect(typed).toBe('NewDummy791');
      for (const reading of servers) {
        const text = await call(reading, 'appium_get_text', {elementUUID: 'field'});
        expect(text).toContain('[secret:QA_PASSWORD]');
        expect(text).not.toContain('NewDummy791');
      }
    }
  });

  test.each([
    ['other secrets', 'QA_PASSWORD=other-value1'],
    ['no secrets', ''],
  ])('does not start a second server with %s', async (_name, file) => {
    await configure('PASSWORD=builtin result');
    const first = await start();
    delete process.env.APPIUM_MCP_SECRETS_FILE;
    if (file) {
      process.env.APPIUM_MCP_SECRETS_FILE = join(directory, 'other.env');
      await writeFile(process.env.APPIUM_MCP_SECRETS_FILE, file);
    }
    await expect(start()).rejects.toThrow('cannot change while the process runs');
    expect(registeredServers).toHaveLength(1);
    expect(await run(first, 'builtin_tool')).toMatchObject({
      content: [{text: '[secret:PASSWORD]'}, {text: 'after [secret:PASSWORD]'}],
    });
    // The first configuration still starts servers.
    await configure('PASSWORD=builtin result');
    await start();
  });

  test('changes nothing when no file is configured', async () => {
    const server = await start();
    expect(await run(server, 'builtin_tool')).toMatchObject({
      content: [{text: 'builtin result'}, {text: 'after builtin result'}],
    });
    expect((server.options as {instructions: string}).instructions).not.toContain('secret');
  });
});

describe('createAppiumMcpServer plugin lifecycle', () => {
  test('disables FastMCP roots negotiation', async () => {
    await createAppiumMcpServer();

    expect(registeredServers[0]?.options).toMatchObject({
      roots: {
        enabled: false,
      },
    });
  });

  test('only registered plugins can replace the UI guidance, and caller instructions remain last', async () => {
    const plugin = {name: 'first', version: '1'};
    const duplicate = {...plugin, getInteractionInstructions: () => 'Skipped duplicate.'};
    const additionalInstructions = 'Use the active test session.';
    const defaults = await createAppiumMcpServer({plugins: [plugin, duplicate], additionalInstructions});
    expect(defaults.options.instructions).toContain('Use appium_gesture for taps and drags');
    expect(defaults.options.instructions).not.toContain('Skipped duplicate.');

    const preferred = {
      ...duplicate,
      name: 'compact',
      getInteractionInstructions: () => 'Use registered ref actions.',
    };
    const server = await createAppiumMcpServer({
      plugins: [plugin, duplicate, preferred, {...duplicate, name: 'later'}],
      additionalInstructions,
    });
    expect(server.options.instructions).toBe(
      defaults.options.instructions?.replace(/^- Use appium_gesture.*$/m, 'Use registered ref actions.'),
    );
    expect(server.options.instructions?.endsWith(additionalInstructions)).toBe(true);
  });

  test('a plugin allowlist intersects the host policy and a skipped duplicate cannot hide tools', async () => {
    const filter = {name: 'filter', version: '1', getToolAllowlist: () => [/^builtin_tool$/, /^blocked_tool$/]};
    await createAppiumMcpServer({
      plugins: [filter, {...filter, getToolAllowlist: () => [/^missing$/]}],
      policy: {allowTools: [/^builtin_tool$/]},
    });
    expect(registeredServers[0].tools.map(({name}) => name)).toEqual(['builtin_tool']);
    await createAppiumMcpServer({plugins: [{...filter, getToolAllowlist: () => [/^blocked_tool$/]}]});
    expect(registeredServers[1].tools.map(({name}) => name)).toEqual(['blocked_tool']);
  });

  test('passes the appium logger to FastMCP', async () => {
    await createAppiumMcpServer();

    const options = registeredServers[0]?.options as {
      logger: Record<string, (...args: unknown[]) => void>;
    };

    options.logger.debug('fastmcp debug');
    options.logger.log('fastmcp log');

    expect(log.debug).toHaveBeenCalledWith('fastmcp debug');
    expect(log.info).toHaveBeenCalledWith('fastmcp log');
  });

  test('local tasks reject HTTP transport', async () => {
    const server = await createAppiumMcpServer({localTasks: true});
    await expect(server.start({transportType: 'httpStream'})).rejects.toThrow(/stdio/);
  });

  test('stdio start quiets logging; httpStream does not', async () => {
    const server = await createAppiumMcpServer();

    await server.start();
    expect(configureStdioTransportLogging).toHaveBeenCalledTimes(1);

    configureStdioTransportLogging.mockClear();
    await server.start({transportType: 'stdio'});
    expect(configureStdioTransportLogging).toHaveBeenCalledTimes(1);

    configureStdioTransportLogging.mockClear();
    await server.start({
      transportType: 'httpStream',
      httpStream: {port: 8080},
    });
    expect(configureStdioTransportLogging).not.toHaveBeenCalled();
  });

  test('installs the Origin guard and disables CORS for factory HTTP servers', async () => {
    const start = jest.spyOn(MockFastMCP.prototype, 'start');
    try {
      const server = await createAppiumMcpServer();
      expect(registeredServers[0]?.options).toEqual(expect.objectContaining({authenticate: expect.any(Function)}));
      await server.start({transportType: 'httpStream', httpStream: {port: 8080, cors: true}});
      expect(start).toHaveBeenCalledWith({
        transportType: 'httpStream',
        httpStream: {endpoint: '/sse', port: 8080, cors: false},
      });
      await server.start({transportType: 'httpStream'});
      expect(start).toHaveBeenLastCalledWith({
        transportType: 'httpStream',
        httpStream: {endpoint: '/sse', port: 8080, cors: false},
      });
    } finally {
      start.mockRestore();
    }
  });

  test('captures the configured Origin allowlist and applies it to HTTP startup', async () => {
    const previous = process.env.APPIUM_MCP_ALLOWED_ORIGINS;
    const start = jest.spyOn(MockFastMCP.prototype, 'start');
    try {
      process.env.APPIUM_MCP_ALLOWED_ORIGINS = 'https://trusted.example, http://localhost:3000';
      const server = await createAppiumMcpServer();
      process.env.APPIUM_MCP_ALLOWED_ORIGINS = 'https://changed.example';
      await server.start({transportType: 'httpStream', httpStream: {port: 8123, cors: true}});
      expect(start).toHaveBeenCalledWith({
        transportType: 'httpStream',
        httpStream: {
          endpoint: '/sse',
          port: 8123,
          cors: {
            origin: ['https://trusted.example', 'http://localhost:3000'],
            credentials: false,
            methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
          },
        },
      });
    } finally {
      if (previous === undefined) {
        delete process.env.APPIUM_MCP_ALLOWED_ORIGINS;
      } else {
        process.env.APPIUM_MCP_ALLOWED_ORIGINS = previous;
      }
      start.mockRestore();
    }
  });

  test('registers plugin capabilities during construction but initializes lazily', async () => {
    let registerCalled = false;
    let initialized = false;

    const plugin: AppiumMcpPlugin = {
      name: 'lazy-plugin',
      version: '1.0.0',
      register(_registry, core) {
        registerCalled = true;
        expect(core.getSessionId()).toBeNull();
      },
      async initialize() {
        initialized = true;
      },
    };

    const server = (await createAppiumMcpServer({
      plugins: [plugin],
    })) as unknown as MockFastMCP;

    expect(registerCalled).toBe(true);
    expect(initialized).toBe(false);

    await server.emitTest('connect', {session: 'client-1'});

    expect(initialized).toBe(true);
  });

  test('wraps built-in tools with beforeCall and afterCall hooks', async () => {
    const calls: string[] = [];
    const plugin: AppiumMcpPlugin = {
      name: 'hook-plugin',
      version: '1.0.0',
      async beforeCall(ctx: ToolCallContext): Promise<void> {
        calls.push(`before:${ctx.toolName}`);
      },
      async afterCall(ctx: ToolCallContext, result: ToolCallResult): Promise<ToolCallResult> {
        calls.push(`after:${ctx.toolName}`);
        return {
          ...result,
          content: [{type: 'text', text: 'modified builtin result'}],
        };
      },
    };

    const server = (await createAppiumMcpServer({
      plugins: [plugin],
    })) as unknown as MockFastMCP;
    const result = (await server.tools[0].execute({}, {})) as ToolCallResult;

    expect(calls).toEqual(['before:builtin_tool', 'after:builtin_tool']);
    expect(result.content[0]).toEqual({
      type: 'text',
      text: 'modified builtin result',
    });
  });

  test('hides nonmatching built-in tools and resources from registration', async () => {
    const server = (await createAppiumMcpServer({
      policy: {
        allowTools: [/^builtin_tool$/],
        allowResources: [/^Generate Code With Locators$/],
      },
    })) as unknown as MockFastMCP;

    expect(server.tools.map((tool) => tool.name)).toEqual(['builtin_tool']);
    expect(server.resources.map((resource) => ('uri' in resource ? resource.uri : resource.uriTemplate))).toEqual([
      'generate://code-with-locators',
    ]);
  });

  test('applies policy to plugin tools before registration', async () => {
    const plugin: AppiumMcpPlugin = {
      name: 'policy-plugin',
      version: '1.0.0',
      register(registry) {
        registry.addTool({
          name: 'plugin_allowed',
          description: 'Allowed plugin tool',
          parameters: testToolParameters,
          execute: async () => ({
            content: [{type: 'text', text: 'allowed'}],
          }),
        });
        registry.addTool({
          name: 'plugin_blocked',
          description: 'Blocked plugin tool',
          parameters: testToolParameters,
          execute: async () => ({
            content: [{type: 'text', text: 'blocked'}],
          }),
        });
      },
    };

    const server = (await createAppiumMcpServer({
      plugins: [plugin],
      policy: {
        allowTools: [/^plugin_allowed$/, /^builtin_tool$/],
      },
    })) as unknown as MockFastMCP;

    expect(server.tools.map((tool) => tool.name)).toEqual(['builtin_tool', 'plugin_allowed']);
  });

  test('allows plugin tools to override built-in tools by name', async () => {
    const plugin: AppiumMcpPlugin = {
      name: 'override-plugin',
      version: '1.0.0',
      register(registry) {
        registry.addTool({
          name: 'builtin_tool',
          description: 'Plugin override for built-in test tool',
          parameters: testToolParameters,
          execute: async () => ({
            content: [{type: 'text', text: 'plugin override result'}],
          }),
        });
      },
    };

    const server = (await createAppiumMcpServer({
      plugins: [plugin],
    })) as unknown as MockFastMCP;

    expect(server.tools.map((tool) => tool.name)).toEqual(['blocked_tool', 'builtin_tool']);

    const overriddenTool = server.tools.find((tool) => tool.name === 'builtin_tool');
    expect(overriddenTool?.description).toBe('Plugin override for built-in test tool');

    const result = (await overriddenTool?.execute({}, {})) as ToolCallResult;
    expect(result.content[0]).toEqual({
      type: 'text',
      text: 'plugin override result',
    });
  });

  test('applies policy to batch tool and resource registration methods', async () => {
    const server = (await createAppiumMcpServer({
      policy: {
        allowTools: [/^builtin_tool$/, /^batch_allowed_/],
        allowResources: [/^Batch Allowed/],
      },
    })) as unknown as MockFastMCP;

    server.addTools([
      {
        name: 'batch_allowed_first',
        description: 'Allowed batch tool',
        parameters: {},
        execute: async () => ({content: []}),
      },
      {
        name: 'batch_blocked',
        description: 'Blocked batch tool',
        parameters: {},
        execute: async () => ({content: []}),
      },
      {
        name: 'batch_allowed_second',
        description: 'Allowed batch tool',
        parameters: {},
        execute: async () => ({content: []}),
      },
    ]);

    server.addResources([
      {
        uri: 'batch://allowed-resource',
        name: 'Batch Allowed Resource',
        load: async () => ({text: 'allowed resource'}),
      },
      {
        uri: 'batch://blocked-resource',
        name: 'Batch Blocked Resource',
        load: async () => ({text: 'blocked resource'}),
      },
    ]);

    server.addResourceTemplates([
      {
        uriTemplate: 'batch://allowed-template/{id}',
        name: 'Batch Allowed Template',
        load: async () => ({text: 'allowed template'}),
      },
      {
        uriTemplate: 'batch://blocked-template/{id}',
        name: 'Batch Blocked Template',
        load: async () => ({text: 'blocked template'}),
      },
    ]);

    expect(server.addToolsCallCount).toBe(1);
    expect(server.addResourcesCallCount).toBe(1);
    expect(server.addResourceTemplatesCallCount).toBe(1);
    expect(server.tools.map((tool) => tool.name)).toEqual([
      'builtin_tool',
      'batch_allowed_first',
      'batch_allowed_second',
    ]);
    expect(server.resources).toEqual([
      expect.objectContaining({
        name: 'Batch Allowed Resource',
        uri: 'batch://allowed-resource',
      }),
      expect.objectContaining({
        name: 'Batch Allowed Template',
        uriTemplate: 'batch://allowed-template/{id}',
      }),
    ]);
  });

  test('keeps plugin hooks for policy-allowed batch tool registrations', async () => {
    const calls: string[] = [];
    const plugin: AppiumMcpPlugin = {
      name: 'batch-hook-plugin',
      version: '1.0.0',
      async beforeCall(ctx: ToolCallContext): Promise<void> {
        calls.push(`before:${ctx.toolName}`);
      },
      async afterCall(ctx: ToolCallContext, result: ToolCallResult): Promise<ToolCallResult> {
        calls.push(`after:${ctx.toolName}`);
        return result;
      },
    };

    const server = (await createAppiumMcpServer({
      plugins: [plugin],
      policy: {
        allowTools: [/^builtin_tool$/, /^batch_allowed$/],
      },
    })) as unknown as MockFastMCP;

    server.addTools([
      {
        name: 'batch_allowed',
        description: 'Allowed batch tool',
        parameters: {},
        execute: async () => ({
          content: [{type: 'text', text: 'batch result'}],
        }),
      },
      {
        name: 'batch_blocked',
        description: 'Blocked batch tool',
        parameters: {},
        execute: async () => ({
          content: [{type: 'text', text: 'blocked result'}],
        }),
      },
    ]);

    expect(server.tools.map((tool) => tool.name)).toEqual(['builtin_tool', 'batch_allowed']);

    const batchTool = server.tools.find((tool) => tool.name === 'batch_allowed');
    await batchTool?.execute({}, {});

    expect(calls).toEqual(['before:batch_allowed', 'after:batch_allowed']);
    expect(log.warn).toHaveBeenCalledWith('Policy denied tool registration: batch_blocked (not_in_allowlist)');
  });

  test('skips fully denied batch registration calls', async () => {
    const server = (await createAppiumMcpServer({
      policy: {
        allowTools: [/^builtin_tool$/],
        allowResources: [/^Generate Code With Locators$/],
      },
    })) as unknown as MockFastMCP;

    server.addTools([
      {
        name: 'batch_blocked_first',
        description: 'Blocked batch tool',
        parameters: {},
        execute: async () => ({content: []}),
      },
      {
        name: 'batch_blocked_second',
        description: 'Blocked batch tool',
        parameters: {},
        execute: async () => ({content: []}),
      },
    ]);
    server.addResources([
      {
        uri: 'batch://blocked-resource',
        name: 'Batch Blocked Resource',
        load: async () => ({text: 'blocked resource'}),
      },
    ]);
    server.addResourceTemplates([
      {
        uriTemplate: 'batch://blocked-template/{id}',
        name: 'Batch Blocked Template',
        load: async () => ({text: 'blocked template'}),
      },
    ]);

    expect(server.addToolsCallCount).toBe(0);
    expect(server.addResourcesCallCount).toBe(0);
    expect(server.addResourceTemplatesCallCount).toBe(0);
    expect(server.tools.map((tool) => tool.name)).toEqual(['builtin_tool']);
    expect(server.resources.map((resource) => resource.name)).toEqual(['Generate Code With Locators']);
    expect(log.warn).toHaveBeenCalledWith('Policy denied tool registration: batch_blocked_first (not_in_allowlist)');
    expect(log.warn).toHaveBeenCalledWith('Policy denied tool registration: batch_blocked_second (not_in_allowlist)');
  });

  test('matches resource templates by name only', async () => {
    const server = (await createAppiumMcpServer({
      policy: {
        allowTools: [/^builtin_tool$/],
        allowResources: [/^Allowed Template$/],
      },
    })) as unknown as MockFastMCP;

    server.addResourceTemplate({
      uriTemplate: 'batch://not-the-policy-target/{id}',
      name: 'Allowed Template',
      load: async () => ({text: 'allowed template'}),
    });

    server.addResourceTemplate({
      uriTemplate: 'batch://allowed-template/{id}',
      load: async () => ({text: 'unnamed template'}),
    });

    expect(server.resources).toEqual([
      expect.objectContaining({
        name: 'Allowed Template',
        uriTemplate: 'batch://not-the-policy-target/{id}',
      }),
    ]);
    expect(log.warn).toHaveBeenCalledWith(
      'Policy denied resource template registration: <unnamed>; uriTemplate=batch://allowed-template/{id} (not_in_allowlist)',
    );
  });

  test('fails during construction when policy allowlists are invalid', async () => {
    await expect(
      createAppiumMcpServer({
        policy: {
          allowTools: ['builtin_tool'] as unknown as RegExp[],
        },
      }),
    ).rejects.toThrow('policy.allowTools must contain only RegExp values');
  });

  test('destroys plugins only after the last client disconnects', async () => {
    let initializeCount = 0;
    let destroyCount = 0;
    const plugin: AppiumMcpPlugin = {
      name: 'lifecycle-plugin',
      version: '1.0.0',
      async initialize() {
        initializeCount += 1;
      },
      async destroy() {
        destroyCount += 1;
      },
    };

    const server = (await createAppiumMcpServer({
      plugins: [plugin],
    })) as unknown as MockFastMCP;

    await server.emitTest('connect', {session: 'client-1'});
    await server.emitTest('connect', {session: 'client-2'});
    await server.emitTest('disconnect', {session: 'client-1'});

    expect(initializeCount).toBe(1);
    expect(destroyCount).toBe(0);

    await server.emitTest('disconnect', {session: 'client-2'});

    expect(destroyCount).toBe(1);
  });

  test('initializes plugins once when clients connect concurrently', async () => {
    let initializeCount = 0;
    let resolveInitialize: (() => void) | undefined;
    let markInitializeStarted: (() => void) | undefined;
    const initializeStarted = new Promise<void>((resolve) => {
      markInitializeStarted = resolve;
    });
    const plugin: AppiumMcpPlugin = {
      name: 'concurrent-plugin',
      version: '1.0.0',
      async initialize() {
        initializeCount += 1;
        markInitializeStarted?.();
        await new Promise<void>((resolve) => {
          resolveInitialize = resolve;
        });
      },
    };

    const server = (await createAppiumMcpServer({
      plugins: [plugin],
    })) as unknown as MockFastMCP;

    const connectA = server.emitTest('connect', {session: 'client-1'});
    const connectB = server.emitTest('connect', {session: 'client-2'});

    await initializeStarted;
    expect(initializeCount).toBe(1);

    resolveInitialize?.();
    await Promise.all([connectA, connectB]);
    expect(initializeCount).toBe(1);
  });

  test('re-initializes only after an in-flight destroy finishes', async () => {
    const calls: string[] = [];
    let resolveDestroy: (() => void) | undefined;
    const plugin: AppiumMcpPlugin = {
      name: 'destroy-race-plugin',
      version: '1.0.0',
      async initialize() {
        calls.push('initialize');
      },
      async destroy() {
        calls.push('destroy-start');
        await new Promise<void>((resolve) => {
          resolveDestroy = resolve;
        });
        calls.push('destroy-end');
      },
    };

    const server = (await createAppiumMcpServer({
      plugins: [plugin],
    })) as unknown as MockFastMCP;

    await server.emitTest('connect', {session: 'client-1'});
    const disconnect = server.emitTest('disconnect', {session: 'client-1'});
    await Promise.resolve();
    const reconnect = server.emitTest('connect', {session: 'client-2'});

    expect(calls).toEqual(['initialize', 'destroy-start']);

    resolveDestroy?.();
    await Promise.all([disconnect, reconnect]);

    expect(calls).toEqual(['initialize', 'destroy-start', 'destroy-end', 'initialize']);
  });

  test('destroys plugins after final disconnect during pending initialization', async () => {
    let initializeCount = 0;
    let destroyCount = 0;
    let resolveInitialize: (() => void) | undefined;
    const plugin: AppiumMcpPlugin = {
      name: 'pending-init-plugin',
      version: '1.0.0',
      async initialize() {
        initializeCount += 1;
        await new Promise<void>((resolve) => {
          resolveInitialize = resolve;
        });
      },
      async destroy() {
        destroyCount += 1;
      },
    };

    const server = (await createAppiumMcpServer({
      plugins: [plugin],
    })) as unknown as MockFastMCP;

    const connect = server.emitTest('connect', {session: 'client-1'});
    await Promise.resolve();
    const disconnect = server.emitTest('disconnect', {session: 'client-1'});

    expect(initializeCount).toBe(1);
    expect(destroyCount).toBe(0);

    resolveInitialize?.();
    await Promise.all([connect, disconnect]);

    expect(destroyCount).toBe(1);
  });

  test('destroys plugins on final disconnect when session cleanup policy is skip', async () => {
    process.env.APPIUM_MCP_ON_CLIENT_DISCONNECT = 'skip';
    sessions = [{sessionId: 'session-1', isActive: true, ownership: 'owned'}];
    let destroyCount = 0;
    const plugin: AppiumMcpPlugin = {
      name: 'skip-policy-plugin',
      version: '1.0.0',
      async initialize() {},
      async destroy() {
        destroyCount += 1;
      },
    };

    const server = (await createAppiumMcpServer({
      plugins: [plugin],
    })) as unknown as MockFastMCP;

    await server.emitTest('connect', {session: 'client-1'});
    await server.emitTest('disconnect', {session: 'client-1'});

    expect(safeDeleteAllSessions).not.toHaveBeenCalled();
    expect(destroyCount).toBe(1);
  });
});

describe('per-server tool masking', () => {
  test('keeps concurrent servers independent, including one with no mask', async () => {
    const servers = await Promise.all(
      [undefined, 'A', 'B'].map((label) =>
        createAppiumMcpServer({maskToolText: label ? (text) => text.replace('builtin', label) : undefined}),
      ),
    );
    const results = await Promise.all(
      servers.map(async (server) => {
        const result = (await (server as unknown as MockFastMCP).tools[0].execute({}, {})) as ToolCallResult;
        return result.content[0];
      }),
    );
    expect(results).toEqual(['builtin', 'A', 'B'].map((name) => ({type: 'text', text: name + ' result'})));
  });

  test.each(['beforeCall', 'afterCall'] as const)('masks %s output', async (hook) => {
    const server = (await createAppiumMcpServer({
      maskToolText: (text) => text.replaceAll('private', 'hidden'),
      plugins: [
        {
          name: 'probe',
          version: '1',
          [hook]: async () => ({
            isError: false,
            content: [{type: 'text', text: 'private'}],
          }),
        },
      ],
    })) as unknown as MockFastMCP;
    expect(await server.tools[0].execute({}, {})).toMatchObject({content: [{type: 'text', text: 'hidden'}]});
  });

  test('drops error causes and stacks when masking a plugin error', async () => {
    const server = (await createAppiumMcpServer({
      maskToolText: (text) => text.replaceAll('private', 'hidden'),
      plugins: [
        {
          name: 'probe',
          version: '1',
          async beforeCall() {
            throw new Error('private', {cause: 'private'});
          },
        },
      ],
    })) as unknown as MockFastMCP;
    const failure = server.tools[0].execute({}, {});
    await expect(failure).rejects.toThrow('hidden');
    await expect(failure).rejects.not.toHaveProperty('cause');
  });

  test('does not expose errors thrown while formatting a plugin failure', async () => {
    const server = (await createAppiumMcpServer({
      maskToolText: (text) => text.replaceAll('private', 'hidden'),
      plugins: [
        {
          name: 'probe',
          version: '1',
          async beforeCall() {
            throw Object.defineProperty(new Error(), 'message', {
              get() {
                throw new Error('private');
              },
            });
          },
        },
      ],
    })) as unknown as MockFastMCP;
    const failure = server.tools[0].execute({}, {});
    await expect(failure).rejects.toBeInstanceOf(Error);
    await expect(failure).rejects.not.toThrow('private');
  });

  test('never falls back to unmasked data if filtering fails', async () => {
    const server = (await createAppiumMcpServer({
      maskToolText() {
        throw new Error('private');
      },
    })) as unknown as MockFastMCP;
    await expect(server.tools[0].execute({}, {})).rejects.toThrow('Could not mask tool result.');
  });
});
