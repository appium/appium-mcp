import {describe, expect, test} from '@jest/globals';

import {
  isSensitiveKey,
  maskToolResult,
  redactForLogging,
  redactString,
  toolErrorMessage,
  withToolLogMask,
} from '../utils/sensitive.js';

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
});

describe('log serialization', () => {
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

  test.each([
    ['https://alice:123",pass@hub.test/wd/hub', 'https://[REDACTED]@hub.test/wd/hub'],
    [
      '[error] request: "https://alice:123",pass@hub.test/wd/hub"',
      '[error] request: "https://[REDACTED]@hub.test/wd/hub"',
    ],
    ['{"level":"info"} https://alice:123",pass@hub.test', '{"level":"info"} https://[REDACTED]@hub.test'],
    ['request to https://alice:123 pass word@hub.test failed', 'request to https://[REDACTED]@hub.test failed'],
    ['https://alice:123;key=value@hub.test/wd/hub', 'https://[REDACTED]@hub.test/wd/hub'],
    ['https://hub.test:4723 owner=bob@example.test', 'https://hub.test:4723 owner=bob@example.test'],
    [
      'request to "https://hub.test:4723" failed for bob@example.test',
      'request to "https://hub.test:4723" failed for bob@example.test',
    ],
  ])('uses the same URL boundaries in logs and tool errors for %s', (message, expected) => {
    expect(redactForLogging({endpoint: message})).toEqual({endpoint: expected});
    expect(toolErrorMessage(new Error(message))).toBe(expected);
    expect(redactForLogging({detail: JSON.stringify({url: message})})).toEqual({
      detail: JSON.stringify({url: expected}),
    });
  });

  test('does not expose a partial secret in errors or logs when URL redaction splits it', () => {
    const message = 'request https://alice:p@ss word123@hub.test failed';
    const filter = (text: string) => text.replaceAll('p@ss word123', '[secret:QA_PASSWORD]');
    expect(toolErrorMessage(new Error(message), filter)).toBe('[REDACTED]');
    expect(redactForLogging({message}, filter)).toEqual({message: '[REDACTED]'});
  });

  test('keeps the diagnostic when both redaction orders agree', () => {
    const mask = (text: string) => text.replaceAll('p@ssword123', '[secret:QA_PASSWORD]');
    const message = 'request failed https://alice:p@ssword123@hub.test/wd/hub';
    const expected = 'request failed https://[REDACTED]@hub.test/wd/hub';
    expect(toolErrorMessage(new Error(message), mask)).toBe(expected);
    expect(redactForLogging({message}, mask)).toEqual({message: expected});
  });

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

  test.each(['[private user]', 'a/b'])('drops a diagnostic when a mask inserts %s into userinfo', (replacement) => {
    const filter = (text: string) => text.replaceAll('alice', replacement);
    expect(redactString('alice https://alice:pw@host/', filter)).toBe('[REDACTED]');
    expect(redactString('alice https://bob:pw@host/', filter)).toBe(`${replacement} https://[REDACTED]@host/`);
  });

  test('honors host filters that match only the URL after userinfo redaction', () => {
    const message = 'request https://alice:pw@internal.test/private failed';
    const filter = (text: string) => text.replace('https://[REDACTED]@internal.test/private', '[endpoint]');
    const expected = 'request [endpoint] failed';
    expect(redactString(message, filter)).toBe(expected);
    expect(redactForLogging({message}, filter)).toEqual({message: expected});
    expect(withToolLogMask(filter, () => toolErrorMessage(new Error(message)))).toBe(expected);
  });

  test('drops a diagnostic if the host filter rejects the URL after redaction', () => {
    const filter = (text: string) => {
      if (text.includes('[REDACTED]@')) {
        throw new Error('filter failed');
      }
      return text;
    };
    expect(redactString('https://alice:pw@internal.test/private', filter)).toBe('[REDACTED]');
  });

  test.each([
    ['failed: ', 'failed: '],
    ['https://user:pw@host failed: ', 'https://[REDACTED]@host failed: '],
  ])('filters caught errors before a tool serializes them (%s)', (prefix, expected) => {
    const filter = (text: string) => text.replaceAll('test"pwd', '[masked]');
    const detail = withToolLogMask(filter, () => toolErrorMessage(new Error(prefix + 'test"pwd')));
    const result = maskToolResult({content: [{type: 'text', text: JSON.stringify({detail})}]}, filter);
    const [block] = result.content;
    expect(block.type).toBe('text');
    if (block.type === 'text') {
      expect(JSON.parse(block.text)).toEqual({detail: expected + '[masked]'});
    }
  });

  test('keeps concurrent error filters isolated and restores the enclosing scope', async () => {
    const format = async () => {
      await Promise.resolve();
      return toolErrorMessage(new Error('private https://user:pw@host'));
    };
    const results = await withToolLogMask(mask, async () => {
      const nested = await Promise.all([withToolLogMask(() => 'other', format), withToolLogMask(undefined, format)]);
      return [...nested, await format()];
    });
    expect(results).toEqual(['other', 'private https://[REDACTED]@host', '[masked] https://[REDACTED]@host']);
    expect(await format()).toBe('private https://[REDACTED]@host');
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
