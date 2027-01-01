import {once} from 'node:events';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {logger} from '@appium/support';
import {afterEach, beforeEach, describe, expect, jest, test} from '@jest/globals';
import wdioLogger from '@wdio/logger';
import {DOMParser} from '@xmldom/xmldom';
import webdriver from 'webdriver';

import {setValue} from '../command.js';
import AgentFocusedPlugin from '../experimental/agent-focused.js';
import {clip} from '../experimental/failure-snapshot.js';
import {maskSecretsInLogs} from '../logger.js';
import type {AppiumMcpCore, McpRegistry} from '../plugin.js';
import {safeDeleteSession, setSession} from '../session-store.js';
import getPageSource from '../tools/interactions/get-page-source.js';
import generateLocators from '../tools/test-generation/locators.js';
import {maskSecrets, stringifyToolJson, withSecretMasking} from '../utils/secret-masking.js';
import {loadSecretsFromEnv, resetSecrets, resolveSecret, secretNames, secretProblem} from '../utils/secrets.js';
import {withToolLogMask} from '../utils/sensitive.js';

const PASSWORD = `p"a,s'<w&o\\ é1`;
const PLACEHOLDER = '{{secret:PASSWORD}}';

let directory: string;

async function load(content: string) {
  const file = join(directory, 'secrets.env');
  await writeFile(file, content);
  process.env.APPIUM_MCP_SECRETS_FILE = file;
  await loadSecretsFromEnv();
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'mcp-secrets-'));
});

afterEach(async () => {
  delete process.env.APPIUM_MCP_SECRETS_FILE;
  resetSecrets();
  await rm(directory, {recursive: true, force: true});
  jest.restoreAllMocks();
});

describe('loading', () => {
  test.each([
    ['another file', 'other.env'],
    ['no file', undefined],
  ])('keeps the secrets of the first server when a later one asks for %s', async (_name, file) => {
    await load('PASSWORD=correct-horse');
    if (file) {
      await writeFile(join(directory, file), 'PASSWORD=other-value1');
      process.env.APPIUM_MCP_SECRETS_FILE = join(directory, file);
    } else {
      delete process.env.APPIUM_MCP_SECRETS_FILE;
    }
    await expect(loadSecretsFromEnv()).rejects.toThrow('cannot change while the process runs');
    expect(resolveSecret(PLACEHOLDER)).toBe('correct-horse');
    expect(maskSecrets('correct-horse other-value1')).toBe('[secret:PASSWORD] other-value1');
  });

  test('does not enable secrets after a server started without them', async () => {
    await loadSecretsFromEnv();
    await expect(load('PASSWORD=correct-horse')).rejects.toThrow('cannot change while the process runs');
    expect(resolveSecret(PLACEHOLDER)).toBe(PLACEHOLDER);
  });

  test('rejects another file while the first one is still loading', async () => {
    await writeFile(join(directory, 'other.env'), 'PASSWORD=other-value1');
    await writeFile(join(directory, 'secrets.env'), 'PASSWORD=correct-horse');
    process.env.APPIUM_MCP_SECRETS_FILE = join(directory, 'secrets.env');
    const first = loadSecretsFromEnv();
    process.env.APPIUM_MCP_SECRETS_FILE = join(directory, 'other.env');
    await expect(loadSecretsFromEnv()).rejects.toThrow('cannot change while the process runs');
    await first;
    expect(resolveSecret(PLACEHOLDER)).toBe('correct-horse');
  });

  test('can load again after the first file failed to load', async () => {
    await expect(load('PASSWORD=short')).rejects.toThrow('at least 6 characters');
    process.env.APPIUM_MCP_SECRETS_FILE = join(directory, 'other.env');
    await writeFile(process.env.APPIUM_MCP_SECRETS_FILE, 'PASSWORD=correct-horse');
    await loadSecretsFromEnv();
    expect(resolveSecret(PLACEHOLDER)).toBe('correct-horse');
  });

  test('keeps the loaded values when the file changes', async () => {
    await load('PASSWORD=correct-horse');
    await load('PASSWORD=other-value1');
    expect(resolveSecret(PLACEHOLDER)).toBe('correct-horse');
  });

  test('treats placeholders as literal text when no file is configured', async () => {
    await loadSecretsFromEnv();
    expect(resolveSecret(PLACEHOLDER)).toBe(PLACEHOLDER);
    expect(maskSecrets(PASSWORD)).toBe(PASSWORD);
    expect(secretNames()).toEqual([]);
  });

  test('reads dotenv syntax', async () => {
    await load('# login\nB_TOKEN="abc def#1"\nexport PASSWORD=`' + PASSWORD + '`\n');
    expect(secretNames()).toEqual(['B_TOKEN', 'PASSWORD']);
    expect(resolveSecret(PLACEHOLDER)).toBe(PASSWORD);
    expect(resolveSecret('{{secret:B_TOKEN}}')).toBe('abc def#1');
  });

  test('accepts comments that contain #', async () => {
    await load('A=first-value # see bug#12\nB="second-value" # see bug#13\n');
    expect(resolveSecret('{{secret:A}}')).toBe('first-value');
    expect(resolveSecret('{{secret:B}}')).toBe('second-value');
  });

  test.each([
    ['', 'contains no NAME=value entries'],
    ['PIN=1234', 'PIN must have at least 6 characters'],
    ['EMPTY=', 'EMPTY must have at least 6 characters'],
    ['WORD=password', 'WORD must not be a plain word'],
    ['BAD-NAME=hidden-value', 'names may contain only'],
    ['A="x{{secret:B}}"', 'A must not contain a secret placeholder'],
    [String.raw`A="hidden-value\"more"`, 'A is ambiguous'],
    ['A=hidden-value#more', 'A is ambiguous'],
    ['A="hidden-value"more', 'A is ambiguous'],
    ['A="hidden-value', 'A is ambiguous'],
  ])('rejects %j without revealing a value', async (content, message) => {
    const error = await load(content).catch((err: Error) => err);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(message);
    expect((error as Error).message).not.toMatch(/1234|hidden-value/);
  });

  test('fails when the file is missing', async () => {
    process.env.APPIUM_MCP_SECRETS_FILE = join(directory, 'missing.env');
    await expect(loadSecretsFromEnv()).rejects.toThrow('APPIUM_MCP_SECRETS_FILE cannot be read (ENOENT)');
  });
});

describe('placeholders', () => {
  test('rejects unknown names and partial text', async () => {
    await load('PASSWORD=correct-horse');
    expect(secretProblem('{{secret:OTHER}}')).toBe('Unknown secret. Available: PASSWORD. Nothing was typed.');
    expect(secretProblem(`${PLACEHOLDER} `)).toContain('must be the entire text');
    expect(secretProblem('{{name}}')).toBeUndefined();
    expect(() => resolveSecret('{{secret:OTHER}}')).toThrow('Unknown secret');
  });

  test('are replaced immediately before the driver command', async () => {
    await load('PASSWORD=correct-horse');
    const driver = {
      elementSendKeys: jest.fn(async (_id: string, _text: string) => null),
      performActions: jest.fn(async () => null),
    };
    await setValue(driver as never, 'field', PLACEHOLDER);
    expect(driver.elementSendKeys.mock.calls[0].slice(0, 2)).toEqual(['field', 'correct-horse']);
    await expect(setValue(driver as never, '', PLACEHOLDER, true)).rejects.toThrow('without w3cActions');
    expect(driver.performActions).not.toHaveBeenCalled();
    await setValue(driver as never, '', 'plain', true);
    expect(driver.performActions).toHaveBeenCalledTimes(1);
  });
});

describe('tool JSON serialization', () => {
  test('masks raw values before escaping and preserves native serialization', async () => {
    await load('PASSWORD=abc123');
    const toJSON = jest.fn(() => ['abc123', 'pass"word', undefined, 7, false]);
    const input = {abc123: {toJSON}, unused: undefined};
    const host = (text: string) => text.replaceAll('abc', 'partial').replaceAll('pass"word', 'safe');
    const output = withToolLogMask(withSecretMasking(host), () => stringifyToolJson(input, 2));
    expect(output).toBe(JSON.stringify({abc123: ['[secret:PASSWORD]', 'safe', null, 7, false]}, null, 2));
    expect(toJSON).toHaveBeenCalledTimes(1);
  });

  test.each([undefined, 2])('keeps masked driver key arrays valid with indent %s', async (space) => {
    await load('PASSWORD=`' + PASSWORD + '`');
    const input = {keys: ['before', ...Array.from(PASSWORD), 'after'], other: ['a', 'b']};
    const expected = {keys: ['before', '[secret:PASSWORD]', 'after'], other: ['a', 'b']};
    const serialized = JSON.stringify(input, null, space);
    expect(JSON.parse(maskSecrets(serialized))).toEqual(expected);
    const result = stringifyToolJson(input, space);
    expect(JSON.parse(result)).toEqual(expected);
    expect(maskSecrets(result)).toBe(result);
  });

  test.each([5, 6, 7])('distinguishes %i comma keys from JSON separators', async (count) => {
    await load('PASSWORD=,,,,,,');
    const keys = Array<string>(count).fill(',');
    const input = ['before,', ...keys, ',after'];
    const expected = ['before,', ...(count < 6 ? keys : ['[secret:PASSWORD]', ...keys.slice(6)]), ',after'];
    const json = JSON.stringify(input);
    expect(JSON.parse(maskSecrets(json))).toEqual(expected);
    expect(JSON.parse(stringifyToolJson(input))).toEqual(expected);
    const host = withSecretMasking((text) => text.replace('before', 'start'));
    const result = withToolLogMask(host, () => stringifyToolJson(input));
    expect(JSON.parse(result)).toEqual(['start,', ...expected.slice(1)]);
  });

  test('preserves JSON separators that look like a literal secret', async () => {
    await load('PASSWORD=`abc","def`');
    const input = ['abc', 'def', 'abc","def'];
    expect(JSON.parse(maskSecrets(JSON.stringify(input)))).toEqual(['abc', 'def', '[secret:PASSWORD]']);
  });

  test('masks driver keys before a host filter can split the sequence', async () => {
    await load('PASSWORD=abc123');
    const host = (text: string) => (text === 'b' ? '#' : text);
    const toJSON = jest.fn(() => ({keys: Array.from('abc123'), other: ['b']}));
    const result = withToolLogMask(withSecretMasking(host), () => stringifyToolJson({toJSON}, 2));
    expect(JSON.parse(result)).toEqual({keys: ['[secret:PASSWORD]'], other: ['#']});
    expect(toJSON).toHaveBeenCalledTimes(1);
  });

  test('preserves raw numeric IDs when both filters are active', async () => {
    await load('PASSWORD=abc123');
    const id = (JSON as JSON & {rawJSON(source: string): unknown}).rawJSON('9007199254740993');
    const mask = withSecretMasking((text) => text.replace('private', 'hidden'));
    const result = withToolLogMask(mask, () => stringifyToolJson({id, label: 'private', keys: Array.from('abc123')}));
    expect(result).toBe('{"id":9007199254740993,"label":"hidden","keys":["[secret:PASSWORD]"]}');
  });

  test('does not start matching driver keys at a quote inside an array item', async () => {
    await load('PASSWORD=abc123');
    const input = ['prefix"a', 'b', 'c', '1', '2', '3'];
    const json = JSON.stringify(input);
    expect(maskSecrets(json)).toBe(json);
    expect(stringifyToolJson(input)).toBe(json);
  });

  test('filters boxed strings before JSON.stringify unboxes them', () => {
    const input = {label: Object('pass"word')};
    const host = (text: string) => text.replaceAll('pass"word', 'safe');
    expect(withToolLogMask(host, () => stringifyToolJson(input))).toBe('{"label":"safe"}');
  });

  test('keeps host filters local to concurrent calls', async () => {
    const input = {text: 'pass"word'};
    const run = (label: string) =>
      withToolLogMask(
        (text) => text.replaceAll(input.text, label),
        async () => {
          await Promise.resolve();
          return stringifyToolJson(input);
        },
      );
    expect(await Promise.all([run('A'), run('B')])).toEqual(['{"text":"A"}', '{"text":"B"}']);
    expect(stringifyToolJson(input)).toBe(JSON.stringify(input));
  });

  test('does not expose a rejected value or the filter error', () => {
    const reject = (text: string): string => {
      throw new Error(text);
    };
    expect(withToolLogMask(reject, () => stringifyToolJson({value: 'private'}))).toBe('{"value":"[REDACTED]"}');
  });
});

describe('masking', () => {
  const xml = PASSWORD.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  test.each([
    ['plain', PASSWORD],
    ['JSON', JSON.stringify(PASSWORD).slice(1, -1)],
    ['nested JSON', JSON.stringify(JSON.stringify(PASSWORD)).slice(3, -3)],
    ['XML attribute', xml],
    ['XML with every quote escaped', xml.replace(/'/g, '&#39;')],
    ['XML in JSON', JSON.stringify(xml).slice(1, -1)],
    ['URL', encodeURIComponent(PASSWORD)],
    ['form data', new URLSearchParams({v: PASSWORD}).toString().slice(2)],
    ['lowercase URL', encodeURIComponent(PASSWORD).replace(/%../g, (hex) => hex.toLowerCase())],
    ['URL with every byte escaped', Buffer.from(PASSWORD).toString('hex').replace(/../g, '%$&')],
    ['script JSON', JSON.stringify(PASSWORD).slice(1, -1).replace(/</g, '\\u003C')],
  ])('covers %s encoding', async (_name, encoded) => {
    await load('PASSWORD=`' + PASSWORD + '`');
    expect(maskSecrets(`<${encoded}|${encoded}>`)).toBe('<[secret:PASSWORD]|[secret:PASSWORD]>');
  });

  test.each([
    ['JSON', String.raw`token1\uD83d\uDe0a`],
    ['XML', 'token1&#x01f60A;'],
    ['URL', 'token1%f0%9F%98%8a'],
  ])('matches mixed-case hex digits in %s without ignoring literal case', async (_format, encoded) => {
    await load('PASSWORD=token1😊');
    expect(maskSecrets(encoded)).toBe('[secret:PASSWORD]');
    expect(maskSecrets('Token1😊')).toBe('Token1😊');
  });

  test('removes the whole entity at the end of a value', async () => {
    await load('PASSWORD=abcde1&');
    expect(maskSecrets('text="abcde1&amp;"')).toBe('text="[secret:PASSWORD]"');
  });

  test.each([String.raw`"abc12\u005C\\end"`, String.raw`"abc12\\\u005cend"`])(
    'masks consecutive backslashes with mixed JSON escapes in %s',
    async (encoded) => {
      await load(String.raw`PASSWORD=abc12\\end`);
      expect(JSON.parse(encoded)).toBe(resolveSecret(PLACEHOLDER));
      expect(JSON.parse(maskSecrets(encoded))).toBe('[secret:PASSWORD]');
    },
  );

  test.each(['abc12&#92;&#x005C;end', String.raw`abc12\%5Cend`])('masks mixed backslash forms in %s', async (text) => {
    await load(String.raw`PASSWORD=abc12\\end`);
    expect(maskSecrets(text)).toBe('[secret:PASSWORD]');
  });

  test.each([
    ['abc123&', 'abc123&amp;', ''],
    ['abc123&', 'abc123&#x26;', ''],
    ['/abc123', '/abc%3123', '\\'],
  ])('masks both literal %s and encoded %s in the same JSON result', async (value, encoded, prefix) => {
    await load(`PASSWORD=${value}`);
    const input = JSON.stringify({path: '\\' + value, other: prefix + encoded});
    expect(JSON.parse(maskSecrets(input))).toEqual({path: '\\[secret:PASSWORD]', other: prefix + '[secret:PASSWORD]'});
  });

  test('keeps longer encoded matches ahead of shorter literals in JSON', async () => {
    await load('SHORT=abc123\nLONG=abc123/end');
    const input = JSON.stringify({path: '\\abc123%2Fend', other: 'abc123'});
    expect(JSON.parse(maskSecrets(input))).toEqual({path: '\\[secret:LONG]', other: '[secret:SHORT]'});
  });

  test.each([
    String.raw`{"n":9007199254740993,"path":"\\abc123"}`,
    String.raw`{"n":1,"n":2,"path":"\\abc123"}`,
    String.raw`[driver] \\abc123`,
  ])('preserves surrounding text when JSON cannot round-trip: %s', async (text) => {
    await load('PASSWORD=abc123');
    expect(maskSecrets(text)).toBe(text.replace('abc123', '[secret:PASSWORD]'));
  });

  test('gives up quickly on a near match with many backslashes', async () => {
    const value = 'abcde' + '\\'.repeat(20);
    await load('PASSWORD=`' + value + '1`');
    const started = performance.now();
    expect(maskSecrets(JSON.stringify(value + '2'))).toBe(JSON.stringify(value + '2'));
    expect(performance.now() - started).toBeLessThan(100);
    const encoded = JSON.stringify(JSON.stringify(value + '1')).slice(1, -1);
    expect(maskSecrets(`${value}1 ${encoded}`)).toBe('[secret:PASSWORD] \\"[secret:PASSWORD]\\"');
  });

  test('prefers the longer of two overlapping values', async () => {
    await load('SHORT=abcde1\nLONG=abcde1-ghi');
    expect(maskSecrets('abcde1-ghi abcde1')).toBe('[secret:LONG] [secret:SHORT]');
  });

  test('runs before a filter supplied by the host', async () => {
    const host = (text: string) => text.replaceAll('b', '*');
    expect(withSecretMasking(host)).toBe(host);
    expect(withSecretMasking()).toBeUndefined();
    await load('PASSWORD=abcde1');
    expect(withSecretMasking(host)?.('b abcde1')).toBe('* [secret:PASSWORD]');
  });
});

describe('clipped labels', () => {
  test('mask a secret before cutting the label', async () => {
    await load('PASSWORD=S3cret-value');
    const label = clip('x'.repeat(90) + 'S3cret-value');
    expect(label).toHaveLength(96);
    expect(label).not.toContain('S3');
  });
});

describe('source tools', () => {
  // Every character here is escaped or split by the inspector views or locators.
  const value = `S3cret"&<>'ZZZ`;
  const attribute = value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const source = `<hierarchy><android.widget.Button class="android.widget.Button" package="app" clickable="true" enabled="true" displayed="true" text="${attribute}" content-desc="${attribute}"/></hierarchy>`;
  const driver = {
    sessionId: 'source',
    isAndroid: true,
    capabilities: {platformName: 'Android', 'appium:automationName': 'UiAutomator2'},
    getAppiumContext: async () => 'NATIVE_APP',
    getPageSource: async () => source,
    deleteSession: async () => null,
  };

  afterEach(async () => {
    await safeDeleteSession('source');
  });

  test.each([
    ['appium_get_page_source', getPageSource, {}],
    ['appium_get_page_source to a file', getPageSource, {saveToFile: true}],
    ['generate_locators', generateLocators, {}],
  ])('%s masks the text, the inspector view and saved files', async (_name, register, args) => {
    await load('PASSWORD=`' + value + '`');
    process.env.PAGE_SOURCES_DIR = directory;
    await setSession(driver as never, 'source', {platformName: 'Android', 'appium:automationName': 'UiAutomator2'});
    type Tool = {execute: (args: object, context: object) => Promise<{isError?: boolean; content: object[]}>};
    const tools: Tool[] = [];
    register({addTool: (tool: Tool) => tools.push(tool), sessions: []} as never);
    const result = await tools[0].execute(args, {log: {info: () => {}, error: () => {}}});
    delete process.env.PAGE_SOURCES_DIR;
    expect(result).not.toHaveProperty('isError', true);
    let output = JSON.stringify(result);
    if ('saveToFile' in args) {
      const {filepath} = JSON.parse((result.content[0] as {text: string}).text) as {filepath: string};
      output = await readFile(filepath, 'utf8');
    } else {
      expect(result.content).toHaveLength(2);
    }
    expect(output).toContain('[secret:PASSWORD]');
    expect(output).not.toMatch(/S3cret|ZZZ/);
  });

  test.each(['&#65;', '&#00065;', '&#x0041;'])('masks %s in saved XML before decoding', async (entity) => {
    await load('PASSWORD=Abc123xyz');
    process.env.PAGE_SOURCES_DIR = directory;
    const encoded = {...driver, getPageSource: async () => `<node text="${entity}bc123xyz"/>`};
    await setSession(encoded as never, 'source', driver.capabilities);
    const execute = jest.fn<(args: object, context: object) => Promise<{content: {text: string}[]}>>();
    getPageSource({addTool: (tool: {execute: never}) => execute.mockImplementation(tool.execute)} as never);
    const result = await execute({saveToFile: true}, {});
    delete process.env.PAGE_SOURCES_DIR;
    const xml = await readFile(JSON.parse(result.content[0].text).filepath, 'utf8');
    const node = new DOMParser().parseFromString(xml, 'text/xml').documentElement;
    expect(node?.getAttribute('text')).toBe('[secret:PASSWORD]');
  });
});

describe('logs', () => {
  const appium = logger.getLogger().unwrap();
  const HOST_VALUE = 'OldDummy791';
  let output: string[];

  beforeEach(async () => {
    output = [];
    jest.spyOn(process.stderr, 'write').mockImplementation((chunk) => output.push(String(chunk)) > 0);
    jest.spyOn(console, 'info').mockImplementation((...args) => void output.push(args.join(' ')));
    // Filters of the host, set before the server starts.
    await appium.loadSecureValuesPreprocessingRules([HOST_VALUE]);
    wdioLogger.setMaskingPatterns({webdriver: `/${HOST_VALUE}/g`});
    wdioLogger('webdriver').setLevel('info');
  });

  afterEach(async () => {
    await appium.loadSecureValuesPreprocessingRules([]);
    wdioLogger('webdriver').maskingPatterns = undefined;
  });

  test('hide the secrets and the values filtered by the host', async () => {
    await load('PASSWORD=NewDummy,791');
    maskSecretsInLogs();
    const line = `${HOST_VALUE} {"text":"NewDummy,791"}`;
    logger.getLogger('driver').info(line);
    wdioLogger('webdriver').info(line);
    expect(appium.record.at(-1)?.message).toBe('**SECURE** {"text":"[secret:PASSWORD]"}');
    expect(output.join('')).toContain('**SECURE** {"text":"[secret:PASSWORD]"}');
    expect(output.join('')).toContain('**MASKED** {"text":"**MASKED**"}');
    expect(output.join('')).not.toMatch(/Dummy/);
  });

  test('reuses both logging filters when a second server starts', async () => {
    await load('PASSWORD=NewDummy,791');
    maskSecretsInLogs();
    const listeners = appium.listeners('log');
    const patterns = wdioLogger('webdriver').maskingPatterns;
    maskSecretsInLogs();
    expect(appium.listeners('log')).toEqual(listeners);
    expect(wdioLogger('webdriver').maskingPatterns).toBe(patterns);
  });

  test('hide the secrets again when a server starts after the host reset its filters', async () => {
    await load('LONG=abcde1-ghiJKL\nSHORT=abcde1');
    maskSecretsInLogs();
    await appium.loadSecureValuesPreprocessingRules(['other']);
    // Starting an Appium server in the same process does this.
    appium.removeAllListeners('log');
    wdioLogger.setMaskingPatterns({webdriver: '/other/g'});
    maskSecretsInLogs();
    // WebDriverAgent receives one array item per character.
    logger.getLogger('driver').info('abcde1-ghiJKL abcde1', JSON.stringify('abcde1'.split('')));
    expect(appium.record.at(-1)?.message).toBe('[secret:LONG] [secret:SHORT] ["[secret:SHORT]"]');
    wdioLogger('webdriver').info('other abcde1-ghiJKL abcde1');
    expect(output.at(-1)).toMatch(/: \*\*MASKED\*\* \*\*MASKED\*\* \*\*MASKED\*\*$/);
  });

  test('do not change without secrets', () => {
    const {maskingPatterns} = wdioLogger('webdriver');
    appium.removeAllListeners('log');
    maskSecretsInLogs();
    expect(wdioLogger('webdriver').maskingPatterns).toBe(maskingPatterns);
    expect(appium.listenerCount('log')).toBe(0);
  });

  test('a remote server receives the value and is asked to hide only the secret', async () => {
    const requests: {text: string; sensitive: unknown}[] = [];
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(chunk as Buffer);
      }
      requests.push({
        text: (JSON.parse(Buffer.concat(chunks).toString()) as {text: string}).text,
        sensitive: req.headers['x-appium-is-sensitive'],
      });
      res.setHeader('content-type', 'application/json').end('{"value":null}');
    });
    await once(server.listen(0, '127.0.0.1'), 'listening');
    try {
      const driver = webdriver.attachToSession({
        sessionId: 'remote',
        hostname: '127.0.0.1',
        port: (server.address() as AddressInfo).port,
        capabilities: {platformName: 'Android'},
        logLevel: 'info',
      });
      // Not registered with the logger, so only the command itself can hide it.
      await load('PASSWORD=per-command-1');
      await setValue(driver, 'field', PLACEHOLDER);
      await setValue(driver, 'field', 'ordinary text');
    } finally {
      server.closeAllConnections();
      server.close();
    }
    expect(requests).toEqual([
      {text: 'per-command-1', sensitive: 'true'},
      {text: 'ordinary text', sensitive: undefined},
    ]);
    expect(output.join('')).toContain('ordinary text');
    expect(output.join('')).not.toContain('per-command-1');
  });
});

describe('agent text entry', () => {
  function fixture(automationName: string) {
    let value = '';
    const driver = {
      getAppiumContext: async () => 'NATIVE_APP',
      getPageSource: async () =>
        '<hierarchy><android.widget.EditText class="android.widget.EditText" clickable="true" enabled="true" displayed="true" text="hint"/></hierarchy>',
      executeScript: async () => ({type: 'Application', isVisible: true, isEnabled: true, children: []}),
      findElements: async () => [{ELEMENT: 'edit'}],
      getActiveElement: async () => ({ELEMENT: 'edit'}),
      getElementAttribute: async (_id: string, name: string) => (name === 'type' ? 'XCUIElementTypeTextField' : value),
      elementClear: jest.fn(async () => null),
      elementSendKeys: jest.fn(async (_id: string, text: string) => {
        value = text;
        return null;
      }),
    };
    const session = {sessionId: 's', driver, metadata: {automationName}};
    const tools = new Map<string, (args: object) => Promise<{isError?: boolean; content: {text: string}[]}>>();
    new AgentFocusedPlugin({iosTextInput: true}).register(
      {
        addTool: ({name, execute}: {name: string; execute: never}) => tools.set(name, execute),
      } as unknown as McpRegistry,
      {getSessionInfo: () => session} as unknown as AppiumMcpCore,
    );
    const call = async (name: string, args: object) => {
      const result = await tools.get(name)?.(args);
      return {isError: result?.isError, text: result?.content[0].text ?? ''};
    };
    return {driver, call};
  }

  test('compares the iOS readback with the value, not the placeholder', async () => {
    await load('PASSWORD=correct-horse');
    const {driver, call} = fixture('XCUITest');
    expect((await call('appium_agent_type', {text: PLACEHOLDER})).text).toContain('"readback":"exact"');
    expect(driver.elementSendKeys.mock.calls[0].slice(0, 2)).toEqual(['edit', 'correct-horse']);
  });

  test('rejects an unknown secret before clearing an iOS field', async () => {
    await load('PASSWORD=correct-horse');
    const {driver, call} = fixture('XCUITest');
    const result = await call('appium_agent_type', {text: '{{secret:OTHER}}', replace: true});
    expect(result).toMatchObject({isError: true, text: expect.stringContaining('Unknown secret')});
    expect(driver.elementClear).not.toHaveBeenCalled();
  });

  test('rejects an unknown secret before running any step of a batch', async () => {
    await load('PASSWORD=correct-horse');
    const {driver, call} = fixture('UiAutomator2');
    const {snapshot} = JSON.parse((await call('appium_agent_snapshot', {})).text);
    const steps = (text: string) => [
      {action: 'clear', ref: 0},
      {action: 'type', ref: 0, text},
    ];
    const result = await call('appium_agent_actions', {snapshot, steps: steps('{{secret:OTHER}}')});
    expect(result).toMatchObject({isError: true, text: expect.stringContaining('Unknown secret')});
    expect(driver.elementClear).not.toHaveBeenCalled();
    // The rejected batch keeps the snapshot usable.
    expect((await call('appium_agent_actions', {snapshot, steps: steps(PLACEHOLDER)})).isError).toBeFalsy();
    expect(driver.elementSendKeys.mock.calls[0].slice(0, 2)).toEqual(['edit', 'correct-horse']);
  });
});
