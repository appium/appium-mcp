import {describe, test, expect, jest} from '@jest/globals';

import type {AppiumMcpPlugin, McpRegistry as McpRegistryType, ToolCallContext, ToolCallResult} from '../plugin.js';

await jest.unstable_mockModule('appium-uiautomator2-driver', () => ({
  AndroidUiautomator2Driver: class MockAndroidUiautomator2Driver {},
}));

await jest.unstable_mockModule('appium-xcuitest-driver', () => ({
  XCUITestDriver: class MockXCUITestDriver {},
}));

await jest.unstable_mockModule('../logger', () => ({
  log: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

await jest.unstable_mockModule('../tools/index', () => ({
  default: jest.fn(),
}));

const {AppiumMcpCore, PluginManager, McpRegistry} = await import('../plugin.js');
const log = (await import('../logger.js')).log as unknown as {
  warn: jest.Mock;
};
const {setSession, safeDeleteAllSessions} = await import('../session-store.js');

// ---------------------------------------------------------------------------
// Minimal FastMCP mock
// ---------------------------------------------------------------------------
type ToolDef = {
  name: string;
  description: string;
  parameters: unknown;
  execute: (args: unknown, ctx: unknown) => Promise<unknown>;
};

function makeMockServer() {
  const registeredTools: ToolDef[] = [];
  const registeredPrompts: unknown[] = [];
  const registeredResources: unknown[] = [];
  const registeredResourceTemplates: unknown[] = [];
  const server: any = {
    addTool(toolDef: ToolDef) {
      const existingIndex = registeredTools.findIndex((tool) => tool.name === toolDef.name);
      if (existingIndex !== -1) {
        registeredTools.splice(existingIndex, 1);
      }
      registeredTools.push(toolDef);
    },
    addPrompt(promptDef: unknown) {
      registeredPrompts.push(promptDef);
    },
    addResource(resourceDef: unknown) {
      registeredResources.push(resourceDef);
    },
    addResourceTemplate(resourceTemplateDef: unknown) {
      registeredResourceTemplates.push(resourceTemplateDef);
    },
    _tools: registeredTools,
    _prompts: registeredPrompts,
    _resources: registeredResources,
    _resourceTemplates: registeredResourceTemplates,
  };
  server.addTool = server.addTool.bind(server);
  server.addPrompt = server.addPrompt.bind(server);
  server.addResource = server.addResource.bind(server);
  server.addResourceTemplate = server.addResourceTemplate.bind(server);
  return server;
}

// ---------------------------------------------------------------------------
// McpRegistry
// ---------------------------------------------------------------------------
describe('McpRegistry', () => {
  test('delegates tool registration to server.addTool', () => {
    const mockServer = makeMockServer();
    const registry = new McpRegistry(mockServer);

    registry.addTool({
      name: 'my_tool',
      description: 'A test tool',
      parameters: {} as any,
      execute: async () => ({
        content: [{type: 'text', text: 'ok'}],
      }),
    });

    expect(mockServer._tools).toHaveLength(1);
    expect(mockServer._tools[0].name).toBe('my_tool');
  });

  test('uses FastMCP replacement behavior for duplicate tool names', async () => {
    const mockServer = makeMockServer();
    const registry = new McpRegistry(mockServer);

    registry.addTool({
      name: 'same_tool',
      description: 'first tool',
      parameters: {} as any,
      execute: async () => ({
        content: [{type: 'text', text: 'first'}],
      }),
    });
    registry.addTool({
      name: 'same_tool',
      description: 'second tool',
      parameters: {} as any,
      execute: async () => ({
        content: [{type: 'text', text: 'second'}],
      }),
    });

    expect(mockServer._tools).toHaveLength(1);
    expect(mockServer._tools[0].description).toBe('second tool');

    const result = (await mockServer._tools[0].execute({}, {})) as {
      content: Array<{text: string}>;
    };
    expect(result.content[0].text).toBe('second');
  });

  test('delegates prompt and resource registration to server methods', () => {
    const mockServer = makeMockServer();
    const registry = new McpRegistry(mockServer);

    registry.addPrompt({
      name: 'my_prompt',
      load: async () => 'Prompt text',
    });
    registry.addResource({
      uri: 'example://resource',
      name: 'Example Resource',
      load: async () => ({text: 'Resource text'}),
    });
    registry.addResourceTemplate({
      uriTemplate: 'example://resource/{name}',
      name: 'Example Resource Template',
      arguments: [{name: 'name', required: true}],
      load: async ({name}) => ({text: `Resource ${name}`}),
    });

    expect(mockServer._prompts).toHaveLength(1);
    expect(mockServer._resources).toHaveLength(1);
    expect(mockServer._resourceTemplates).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// AppiumMcpCore
// ---------------------------------------------------------------------------
describe('AppiumMcpCore', () => {
  test('exposes session identity and ownership state', async () => {
    const core = new AppiumMcpCore();
    const driver = {deleteSession: async () => {}} as any;

    await safeDeleteAllSessions();
    expect(core.getSessionId()).toBeNull();
    expect(core.getSessionInfo()).toBeNull();

    await setSession(driver, 'session-1', {platformName: 'Android'}, 'owned');

    expect(core.getSessionId()).toBe('session-1');
    expect(core.getSessionInfo('session-1')).not.toBeNull();

    await safeDeleteAllSessions();
  });
});

// ---------------------------------------------------------------------------
// PluginManager – registration
// ---------------------------------------------------------------------------
describe('PluginManager.register', () => {
  test('registers plugins and logs them', () => {
    const server = makeMockServer();
    const manager = new PluginManager(server);

    const plugin: AppiumMcpPlugin = {name: 'test-plugin', version: '0.1.0'};
    manager.register([plugin]);

    // No errors thrown means registration succeeded.
  });

  test('skips duplicate plugin names', () => {
    const server = makeMockServer();
    const manager = new PluginManager(server);

    const plugin: AppiumMcpPlugin = {name: 'dup', version: '1.0.0'};
    manager.register([plugin, plugin]);

    // Should not throw.
  });

  test('installs the tool interceptor only once', async () => {
    const server = makeMockServer();
    const manager = new PluginManager(server);
    let beforeCallCount = 0;

    const pluginA: AppiumMcpPlugin = {
      name: 'plugin-a',
      version: '1.0.0',
      async beforeCall(): Promise<void> {
        beforeCallCount += 1;
      },
    };
    const pluginB: AppiumMcpPlugin = {
      name: 'plugin-b',
      version: '1.0.0',
    };

    manager.register([pluginA]);
    manager.register([pluginB]);

    server.addTool({
      name: 'target_tool',
      description: 'test',
      parameters: {},
      execute: async () => ({
        content: [{type: 'text', text: 'original'}],
      }),
    });

    const wrappedTool = server._tools[0];
    await wrappedTool.execute({}, {});

    expect(beforeCallCount).toBe(1);
  });

  test('routes batch tool registration through addTool', () => {
    const server = makeMockServer();
    const manager = new PluginManager(server);

    manager.register([{name: 'batch-plugin', version: '1.0.0'}]);

    server.addTools([
      {
        name: 'batch_tool',
        description: 'test',
        parameters: {},
        execute: async () => ({content: []}),
      },
    ]);

    expect(server._tools.map((tool: ToolDef) => tool.name)).toEqual(['batch_tool']);
  });
});

// ---------------------------------------------------------------------------
// PluginManager – beforeCall short-circuit
// ---------------------------------------------------------------------------
describe('PluginManager beforeCall hook', () => {
  test('allows before-hook to short-circuit tool execution', async () => {
    const server = makeMockServer();
    const manager = new PluginManager(server);

    let originalExecuteCalled = false;

    const plugin: AppiumMcpPlugin = {
      name: 'short-circuit-plugin',
      version: '1.0.0',
      async beforeCall(_ctx: ToolCallContext): Promise<ToolCallResult> {
        return {
          isError: false,
          content: [{type: 'text', text: 'intercepted'}],
          structuredContent: {status: 'intercepted'},
          _meta: {source: 'before-hook'},
        };
      },
    };

    manager.register([plugin]);

    // Register a tool whose execute we can spy on.
    server.addTool({
      name: 'target_tool',
      description: 'test',
      parameters: {},
      execute: async () => {
        originalExecuteCalled = true;
        return {content: [{type: 'text', text: 'original'}]};
      },
    });

    // Find the wrapped tool and call it.
    const wrappedTool = server._tools[0];
    const result: any = await wrappedTool.execute({}, {});

    expect(originalExecuteCalled).toBe(false);
    expect(result.content[0].text).toBe('intercepted');
    expect(result.structuredContent).toEqual({status: 'intercepted'});
    expect(result._meta).toEqual({source: 'before-hook'});
  });
});

// ---------------------------------------------------------------------------
// PluginManager – afterCall result modification
// ---------------------------------------------------------------------------
describe('PluginManager afterCall hook', () => {
  test.each(['none', 'observe', 'edit'] as const)('preserves UI data with a %s hook', async (mode) => {
    const server = makeMockServer();
    const manager = new PluginManager(server);
    const original: ToolCallResult = {
      isError: false,
      content: [{type: 'text', text: 'Screenshot saved'}],
      structuredContent: {screenshot: {data: 'image-data', mimeType: 'image/png'}},
      _meta: {artifactId: 'screenshot-1'},
    };
    const plugin: AppiumMcpPlugin = {name: 'ui-plugin', version: '1.0.0'};
    if (mode !== 'none') {
      plugin.afterCall = async (_ctx, result) => {
        expect(result.structuredContent).toBe(original.structuredContent);
        expect(result._meta).toBe(original._meta);
        if (mode === 'edit') {
          return {...result, content: [{type: 'text', text: 'Updated message'}]};
        }
      };
    }
    manager.register([plugin]);
    server.addTool({name: 'screenshot', execute: async () => original});

    const result = await server._tools[0].execute({}, {});

    expect(result).toEqual({
      ...original,
      content: mode === 'edit' ? [{type: 'text', text: 'Updated message'}] : original.content,
    });
  });

  test('retains complete replacement semantics when a hook removes UI data', async () => {
    const server = makeMockServer();
    const manager = new PluginManager(server);
    const replacement: ToolCallResult = {isError: true, content: [{type: 'text', text: 'blocked'}]};
    manager.register([
      {
        name: 'replace-result',
        version: '1.0.0',
        afterCall: async () => replacement,
      },
    ]);
    server.addTool({
      name: 'screenshot',
      execute: async () => ({
        content: [{type: 'text', text: 'Screenshot saved'}],
        structuredContent: {screenshot: {data: 'image-data'}},
        _meta: {artifactId: 'screenshot-1'},
      }),
    });

    expect(await server._tools[0].execute({}, {})).toEqual(replacement);
  });

  test('allows after-hook to modify the result', async () => {
    const server = makeMockServer();
    const manager = new PluginManager(server);

    const plugin: AppiumMcpPlugin = {
      name: 'result-modifier',
      version: '1.0.0',
      async afterCall(_ctx: ToolCallContext, result: ToolCallResult): Promise<ToolCallResult> {
        return {
          ...result,
          content: [
            {
              type: 'text',
              text: 'modified: ' + (result.content[0] as any).text,
            },
          ],
        };
      },
    };

    manager.register([plugin]);

    server.addTool({
      name: 'tool_to_modify',
      description: 'test',
      parameters: {},
      execute: async () => ({
        content: [{type: 'text', text: 'original result'}],
      }),
    });

    const wrappedTool = server._tools[0];
    const result: any = await wrappedTool.execute({}, {});

    expect(result.content[0].text).toBe('modified: original result');
  });

  test('passes through the result when after-hook returns nothing', async () => {
    const server = makeMockServer();
    const manager = new PluginManager(server);
    let afterHookCalled = false;

    const plugin: AppiumMcpPlugin = {
      name: 'pass-through',
      version: '1.0.0',
      async afterCall(): Promise<void> {
        afterHookCalled = true;
      },
    };

    manager.register([plugin]);

    server.addTool({
      name: 'tool_to_pass_through',
      description: 'test',
      parameters: {},
      execute: async () => ({
        content: [{type: 'text', text: 'original result'}],
      }),
    });

    const wrappedTool = server._tools[0];
    const result: any = await wrappedTool.execute({}, {});

    expect(afterHookCalled).toBe(true);
    expect(result.content[0].text).toBe('original result');
  });
});

// ---------------------------------------------------------------------------
// PluginManager – initialize / destroy lifecycle
// ---------------------------------------------------------------------------
describe('PluginManager lifecycle', () => {
  test('calls initialize on plugins that implement it', async () => {
    const server = makeMockServer();
    const manager = new PluginManager(server);

    let initialized = false;
    const plugin: AppiumMcpPlugin = {
      name: 'lifecycle-plugin',
      version: '1.0.0',
      async initialize() {
        initialized = true;
      },
    };

    manager.register([plugin]);
    await manager.initialize();

    expect(initialized).toBe(true);
  });

  test('calls destroy on plugins in reverse order', async () => {
    const server = makeMockServer();
    const manager = new PluginManager(server);

    const order: string[] = [];

    const pluginA: AppiumMcpPlugin = {
      name: 'plugin-a',
      version: '1.0.0',
      async destroy() {
        order.push('a');
      },
    };
    const pluginB: AppiumMcpPlugin = {
      name: 'plugin-b',
      version: '1.0.0',
      async destroy() {
        order.push('b');
      },
    };

    manager.register([pluginA, pluginB]);
    await manager.destroy();

    expect(order).toEqual(['b', 'a']);
  });
});

// ---------------------------------------------------------------------------
// PluginManager – register delegation
// ---------------------------------------------------------------------------
describe('PluginManager.registerPluginCapabilities', () => {
  test('calls register on plugins that implement it', () => {
    const server = makeMockServer();
    const manager = new PluginManager(server);

    let called = false;
    const plugin: AppiumMcpPlugin = {
      name: 'tool-registrar',
      version: '1.0.0',
      register(registry: McpRegistryType) {
        called = true;
        registry.addTool({
          name: 'custom_tool',
          description: 'A custom tool',
          parameters: {} as any,
          execute: async () => ({
            content: [{type: 'text', text: 'custom'}],
          }),
        });
      },
    };

    manager.register([plugin]);
    manager.registerPluginCapabilities();

    expect(called).toBe(true);
    // The interceptor wraps addTool, so our custom_tool is in server._tools
    const names = server._tools.map((t: ToolDef) => t.name);
    expect(names).toContain('custom_tool');
  });

  test('skips duplicate capability registration by plugin name', () => {
    const server = makeMockServer();
    const manager = new PluginManager(server);

    let registerCount = 0;
    const plugin: AppiumMcpPlugin = {
      name: 'repeat-registrar',
      version: '1.0.0',
      register(registry: McpRegistryType) {
        registerCount += 1;
        registry.addTool({
          name: 'repeat_tool',
          description: 'A repeat tool',
          parameters: {} as any,
          execute: async () => ({
            content: [{type: 'text', text: 'repeat'}],
          }),
        });
      },
    };

    log.warn.mockClear();
    manager.register([plugin]);
    manager.registerPluginCapabilities();
    manager.registerPluginCapabilities();

    expect(registerCount).toBe(1);
    expect(server._tools).toHaveLength(1);
    expect(log.warn).toHaveBeenCalledWith('[PluginManager] Duplicate plugin name "repeat-registrar" – skipping.');
  });
});

describe('PluginManager normalizes FastMCP tool results', () => {
  test.each([
    {label: 'string', raw: 'hello', content: [{type: 'text', text: 'hello'}]},
    {label: 'empty string', raw: '', content: [{type: 'text', text: ''}]},
    {label: 'void', raw: undefined, content: []},
    {label: 'null', raw: null, content: []},
    {label: 'text block', raw: {type: 'text', text: 'hello'}, content: [{type: 'text', text: 'hello'}]},
    {
      label: 'image block',
      raw: {type: 'image', data: 'png', mimeType: 'image/png'},
      content: [{type: 'image', data: 'png', mimeType: 'image/png'}],
    },
  ])('normalizes $label before invoking afterCall', async ({raw, content}) => {
    const server = makeMockServer();
    const afterCall = jest.fn(async (_ctx: ToolCallContext, _result: ToolCallResult) => {});
    new PluginManager(server).register([{name: 'observer', version: '1.0.0', afterCall}]);
    server.addTool({name: 'test', execute: async () => raw});

    const result = await server._tools[0].execute({}, {});
    expect(result).toEqual({content, isError: false});
    expect(afterCall).toHaveBeenCalledWith(expect.anything(), result);
  });

  test('allows afterCall to edit normalized string content', async () => {
    const server = makeMockServer();
    new PluginManager(server).register([
      {
        name: 'editor',
        version: '1.0.0',
        afterCall: async (_ctx, result) => ({
          ...result,
          content: [...result.content, {type: 'text', text: 'extra'}],
        }),
      },
    ]);
    server.addTool({name: 'test', execute: async () => 'hello'});
    expect(await server._tools[0].execute({}, {})).toEqual({
      content: [
        {type: 'text', text: 'hello'},
        {type: 'text', text: 'extra'},
      ],
      isError: false,
    });
  });

  test.each(['pass"word', 'pass\\word', 'pass\nword'])(
    'masks structured output before JSON escaping %j',
    async (value) => {
      const server = makeMockServer();
      const mask = (text: string) => text.replaceAll(value, 'hidden');
      new PluginManager(server, mask).register([
        {
          name: 'observer',
          version: '1.0.0',
          afterCall: async (_, result) => ({
            ...result,
            content: [{type: 'text', text: value}, ...result.content],
          }),
        },
      ]);
      server.addTool({name: 'test', outputSchema: {}, execute: async () => ({key: value})});
      const result = await server._tools[0].execute({}, {});
      expect(result.structuredContent).toEqual({key: 'hidden'});
      expect(result.content[0].text).toBe('hidden');
      expect(JSON.parse(result.content[1].text)).toEqual(result.structuredContent);
    },
  );

  test.each([
    {content: []},
    {content: ['private']},
    {content: [{type: 'text', text: 'private'}]},
    {content: ['private'], isError: true},
    {content: [{type: 'image', data: 'private'}]},
    {content: [{type: 'audio', data: 'private', mimeType: 'audio/wav'}]},
    {content: [{type: 'text', text: 'private'}], label: 'private'},
  ])('keeps domain data with a content field under structuredContent: %j', async (data) => {
    const server = makeMockServer();
    new PluginManager(server, (text) => text.replaceAll('private', 'hidden')).register([]);
    server.addTool({name: 'test', outputSchema: {}, execute: async () => data});
    const result = await server._tools[0].execute({}, {});
    const expected = JSON.stringify(data).replaceAll('private', 'hidden');
    expect(result.structuredContent).toEqual(JSON.parse(expected));
    expect(result.content).toEqual([{type: 'text', text: expected}]);
  });

  test('preserves a valid MCP envelope for tools with an output schema', async () => {
    const server = makeMockServer();
    new PluginManager(server, (text) => text.replaceAll('YWJj', 'hidden')).register([]);
    const content = [{type: 'image', mimeType: 'image/png', data: 'YWJj'}];
    server.addTool({
      name: 'test',
      outputSchema: {},
      execute: async () => ({content, structuredContent: {label: 'YWJj'}}),
    });
    expect(await server._tools[0].execute({}, {})).toEqual({
      content,
      structuredContent: {label: 'hidden'},
      isError: false,
    });
  });

  test('wraps raw output-schema data as structuredContent', async () => {
    const server = makeMockServer();
    new PluginManager(server).register([{name: 'observer', version: '1.0.0'}]);
    server.addTool({name: 'test', outputSchema: {}, execute: async () => ({count: 2})});
    expect(await server._tools[0].execute({}, {})).toEqual({
      content: [{type: 'text', text: '{"count":2}'}],
      structuredContent: {count: 2},
      isError: false,
    });
  });
});
