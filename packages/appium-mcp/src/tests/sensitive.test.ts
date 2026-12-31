import {describe, expect, test} from '@jest/globals';

import {createSession} from '../session/create.js';
import {
  isSensitiveKey,
  maskToolResult,
  redactForLogging,
  redactString,
  redactUrlCredentials,
  sanitizeUrlForDisplay,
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

  test('sanitizes standalone URLs including passwords with spaces, brackets, and unparseable inputs', async () => {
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

    await expect(
      createSession({
        platform: 'general',
        remoteServerUrl: spacedCredentialUrl,
      }),
    ).rejects.toThrow('Invalid remoteServerUrl: https://[REDACTED]@hub.test/wd/hub?debug=1.');

    await expect(
      createSession({
        platform: 'general',
        remoteServerUrl: 'not-a-url https://alice:secret@hub.test',
      }),
    ).rejects.toThrow('Invalid remoteServerUrl: [REDACTED_URL].');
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
