import {describe, expect, test} from '@jest/globals';

import {
  isSensitiveKey,
  maskToolResult,
  redactForLogging,
  redactString,
  redactUrlCredentials,
  sanitizeUrlForDisplay,
  toolErrorMessage,
} from '../utils/sensitive.js';
import {validateRemoteServerUrl} from '../utils/url.js';

describe('sensitive key matching', () => {
  test('matches common secret key variants', () => {
    expect(isSensitiveKey('apiKey')).toBe(true);
    expect(isSensitiveKey('api_key')).toBe(true);
    expect(isSensitiveKey('client-secret')).toBe(true);
    expect(isSensitiveKey('remoteServerUrl')).toBe(true);
    expect(isSensitiveKey('Authorization')).toBe(true);
    expect(isSensitiveKey('sauce:accessKey')).toBe(true);
    expect(isSensitiveKey('private-key')).toBe(true);
  });

  test('does not match ordinary input names', () => {
    expect(isSensitiveKey('platformName')).toBe(false);
    expect(isSensitiveKey('sessionId')).toBe(false);
    expect(isSensitiveKey('elementId')).toBe(false);
  });

  test('redacts nested secret values and URL credentials for logging', () => {
    expect(
      redactForLogging({
        capabilities: {'sauce:options': {accessKey: 'cloud-secret'}},
        endpoint: 'https://alice:password@example.test/wd/hub',
      }),
    ).toEqual({
      capabilities: {'sauce:options': {accessKey: '[REDACTED]'}},
      endpoint: 'https://[REDACTED]@example.test/wd/hub',
    });
  });

  test('redacts typed text at either depth without changing what the driver receives', () => {
    const step = {action: 'type', ref: 1, text: 'private'};
    expect(redactForLogging({text: step.text})).toEqual({text: '[REDACTED]'});
    expect(redactForLogging({steps: [step]})).toEqual({steps: [{...step, text: '[REDACTED]'}]});
    expect(step.text).toBe('private');
  });

  test('redacts credentials embedded in arbitrary error text', () => {
    expect(redactUrlCredentials('request to https://alice:password@example.test failed')).toBe(
      'request to https://[REDACTED]@example.test failed',
    );
  });

  test('sanitizes standalone URLs including passwords with spaces, brackets, and unparseable inputs', () => {
    const spacedCredentialUrl = 'https://alice:demo pass@hub.test/wd/hub?debug=1';
    expect(sanitizeUrlForDisplay(spacedCredentialUrl)).toBe('https://[REDACTED]@hub.test/wd/hub?debug=1');
    expect(sanitizeUrlForDisplay('https://alice:demo[]pass@hub.test/wd/hub')).toBe(
      'https://[REDACTED]@hub.test/wd/hub',
    );
    expect(sanitizeUrlForDisplay('https://alice:demo[1]pass@hub.test/wd/hub')).toBe(
      'https://[REDACTED]@hub.test/wd/hub',
    );
    expect(sanitizeUrlForDisplay('https://alice:demo{}pass@hub.test/wd/hub')).toBe(
      'https://[REDACTED]@hub.test/wd/hub',
    );
    expect(sanitizeUrlForDisplay('https://hub.test/wd/hub')).toBe('https://hub.test/wd/hub');
    expect(sanitizeUrlForDisplay('not-a-url https://alice:secret@hub.test')).toBe('[REDACTED_URL]');

    expect(() => validateRemoteServerUrl(spacedCredentialUrl)).toThrow(
      'Invalid remoteServerUrl: https://[REDACTED]@hub.test/wd/hub?debug=1.',
    );
    expect(() => validateRemoteServerUrl('not-a-url https://alice:secret@hub.test')).toThrow(
      'Invalid remoteServerUrl: [REDACTED_URL].',
    );
  });
});

describe('URL credentials in logs and errors', () => {
  test.each([
    'alice@corp.test:p@ss@word',
    'alice@corp.test:demo pass',
    "alice:it'sSecret",
    'alice:p<ass>',
    'alice:p",ass',
    'alice:p","ass',
    'alice:demo[]pass',
    'alice:demo[1]pass',
    'alice:demo{}pass',
    'alice:demo pass',
    'alice:p@ss word',
    'alice:123 456',
    'alice:123 pass',
    ':demo pass',
    'alice:p%40ss',
  ])('removes %s from text and serialized fields', (credentials) => {
    const url = `https://${credentials}@hub.test`;
    const safe = 'https://[REDACTED]@hub.test';
    const message = (endpoint: string) => `request to "${endpoint}/wd/hub" failed`;
    const json = (endpoint: string) => JSON.stringify({url: endpoint, owner: 'alice@corp.test'});
    expect(redactUrlCredentials(url + ' failed for alice@corp.test')).toBe(safe + ' failed for alice@corp.test');
    expect(toolErrorMessage(new Error(message(url)))).toBe(message(safe));
    expect(redactForLogging({endpoint: url, detail: json(url)})).toEqual({endpoint: safe, detail: json(safe)});
  });

  test.each([
    'https://hub.test?email=alice@corp.test',
    'https://hub.test#owner=alice@corp.test',
    'https://hub.test/users/alice@corp.test',
    '{"url":"https://hub.test:4723","owner":"alice@corp.test"}',
    'https://[::1]:4723 failed for alice@corp.test',
    '[{"url":"https://hub.test"},{"owner":"alice@corp.test"}]',
    'https://hub.test:4723 failed for alice@corp.test',
    'http://grid:4723 failed for alice@corp.test',
    '{"url":"http://grid:4723","owner":"alice@corp.test"}',
    'request failed: {"url":"https://hub.test","owner":"alice@corp.test"}',
    '["https://hub.test","alice@corp.test"]',
    '["https://hub.test",null,"alice@corp.test"]',
    'https://hub.test:443, owner=alice@corp.test',
    'https://hub.test:443. Contact alice@corp.test',
  ])('leaves unrelated email addresses intact in %s', (message) => {
    expect(redactUrlCredentials(message)).toBe(message);
    const nested = JSON.stringify({error: message});
    expect(redactUrlCredentials(nested)).toBe(nested);
  });

  test.each([',owner=', ';email=', ' failed for '])('keeps the contact after a URL (%s)', (separator) => {
    const contact = separator + 'alice@corp.test';
    expect(redactUrlCredentials('http://user:pw@grid' + contact)).toBe('http://[REDACTED]@grid' + contact);
    expect(redactUrlCredentials('https://user:p@ss@hub.test' + contact)).toBe('https://[REDACTED]@hub.test' + contact);
  });

  test('preserves the original JSON text around URLs in keys and values', () => {
    const payload = (user: string) =>
      `{ "https://${user}@hub.test": 9007199254740993, "__proto__":"a","url":"https://${user}@hub.test","owner":"alice@corp.test"}`;
    const input = payload('alice:p@ss');
    const expected = payload('[REDACTED]');
    expect(redactUrlCredentials(input)).toBe(expected);
    expect(toolErrorMessage(new Error('request failed: ' + input))).toBe('request failed: ' + expected);
    expect(redactUrlCredentials(JSON.stringify({error: input}))).toBe(JSON.stringify({error: expected}));
  });

  test('keeps credentials separate across URLs and preserves paths, queries and fragments', () => {
    const input = 'https://user:p@ss@hub.test/wd?owner=a@b then http://user:pw@localhost:4723#c@d';
    const expected = 'https://[REDACTED]@hub.test/wd?owner=a@b then http://[REDACTED]@localhost:4723#c@d';
    expect(redactUrlCredentials(input)).toBe(expected);
    expect(redactUrlCredentials(expected)).toBe(expected);
  });

  test('removes all userinfo before passing the message to a tool text filter', () => {
    const mask = (text: string) => text.replaceAll('p@ssword123', '[secret:QA_PASSWORD]');
    const message = 'request failed https://alice:p@ssword123@hub.test/wd/hub';
    const expected = 'request failed https://[REDACTED]@hub.test/wd/hub';
    expect(toolErrorMessage(new Error(message), mask)).toBe(expected);
    expect(redactForLogging({message}, mask)).toEqual({message: expected});
  });
});

describe('log serialization', () => {
  test.each([
    {name: 'root', input: Buffer.from('abc'), expected: '[buffer:3]'},
    {name: 'nested', input: {chunks: [Buffer.alloc(0)]}, expected: {chunks: ['[buffer:0]']}},
    {name: 'sensitive key', input: {token: Buffer.from('abc')}, expected: {token: '[REDACTED]'}},
    {name: 'custom toJSON', input: {toJSON: () => Buffer.from('abc')}, expected: '[buffer:3]'},
  ])('summarizes Buffers ($name)', ({input, expected}) => {
    expect(redactForLogging(input)).toEqual(expected);
  });

  test('reads getters once, including properties named type and data', () => {
    let reads = 0;
    const item = {
      get type() {
        reads++;
        return 'chunk';
      },
      get data() {
        reads++;
        return Buffer.from('abc');
      },
    };
    expect(redactForLogging(item)).toEqual({type: 'chunk', data: '[buffer:3]'});
    expect(reads).toBe(2);
  });

  test('leaves toJSON key handling and recursion to JSON.stringify', () => {
    const keys: string[] = [];
    class Items extends Array<string> {
      toJSON() {
        throw new Error('unexpected second call');
      }
    }
    const item = {
      toJSON(key: string) {
        keys.push(key);
        return new Items('ok');
      },
    };
    expect(redactForLogging({payload: item, items: [item]})).toEqual({payload: ['ok'], items: [['ok']]});
    expect(keys).toEqual(['payload', '0']);
  });

  test('falls back safely for cycles and masking failures', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(redactForLogging(cyclic)).toBe('[Unserializable value]');
    expect(
      redactString('private', () => {
        throw new Error('private');
      }),
    ).toBe('[REDACTED]');
  });
});

describe('server-local text masking', () => {
  const mask = (text: string) => text.replaceAll('private', '[masked]');

  test.each(['[private user]', 'a/b'])('preserves URL redaction when a mask inserts %s', (replacement) => {
    const filter = (text: string) => text.replaceAll('alice', replacement);
    expect(redactString('alice https://alice:pw@host/', filter)).toBe(`${replacement} https://[REDACTED]@host/`);
  });

  test('combines log policies without altering the input', () => {
    const input = {label: 'private https://user:pw@host/', text: 'typed', source: 'x'.repeat(2001)};
    expect(redactForLogging(input, mask)).toEqual({
      label: '[masked] https://[REDACTED]@host/',
      text: '[REDACTED]',
      source: '[string:2001]',
    });
    expect(input.label).toContain('private');
  });

  test('filters strings that JSON unboxes after running the replacer', () => {
    const data = {label: Object('private')};
    expect(redactForLogging(data, mask)).toEqual({label: '[masked]'});
    expect(maskToolResult({content: [], structuredContent: data}, mask).structuredContent).toEqual({label: '[masked]'});
  });

  test('does not retain a custom array serializer on filtered content', () => {
    class Blocks extends Array<{type: 'text'; text: string}> {
      toJSON() {
        return [{type: 'text', text: 'private'}];
      }
    }
    const content = new Blocks({type: 'text', text: 'private'});
    expect(JSON.parse(JSON.stringify(maskToolResult({content}, mask))).content).toEqual([
      {type: 'text', text: '[masked]'},
    ]);
  });

  test('keeps long text and binary content while masking metadata and structured data', () => {
    const long = 'x'.repeat(2001);
    const result = {
      content: [
        {type: 'text' as const, text: long + 'private'},
        {type: 'image' as const, mimeType: 'image/png', data: 'private', _meta: {label: 'private'}},
        {type: 'audio' as const, mimeType: 'audio/wav', data: 'private'},
        {type: 'resource' as const, resource: {uri: 'file:///private', blob: 'private'}},
      ],
      structuredContent: {items: [{type: 'image', data: 'private', blob: 'private'}]},
      _meta: {label: 'private'},
    };
    expect(maskToolResult(result, mask)).toEqual({
      content: [
        {type: 'text', text: long + '[masked]'},
        {...result.content[1], _meta: {label: '[masked]'}},
        result.content[2],
        {type: 'resource', resource: {uri: 'file:///[masked]', blob: 'private'}},
      ],
      structuredContent: {items: [{type: 'image', data: '[masked]', blob: '[masked]'}]},
      _meta: {label: '[masked]'},
    });
    expect(result._meta.label).toBe('private');
  });
});
