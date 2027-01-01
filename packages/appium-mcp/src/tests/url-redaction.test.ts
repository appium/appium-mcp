import {describe, expect, test} from '@jest/globals';

import {redactUrlCredentials, sanitizeUrlForDisplay} from '../utils/sensitive.js';

describe('sanitizeUrlForDisplay', () => {
  test.each([
    'demo pass',
    '123 blue moon',
    'p@ss word',
    '123 456',
    '123 pass',
    'p@ss key=value',
    'demo[]pass',
    'demo[1]pass',
    'demo{}pass',
  ])('removes the password %s', (password) => {
    expect(sanitizeUrlForDisplay(`https://alice:${password}@hub.test/wd/hub?debug=1`)).toBe(
      'https://[REDACTED]@hub.test/wd/hub?debug=1',
    );
  });

  test.each(['alice@corp.test:demo pass', ':demo pass'])('removes standalone userinfo %s', (userinfo) => {
    expect(sanitizeUrlForDisplay(`https://${userinfo}@hub.test/wd/hub`)).toBe('https://[REDACTED]@hub.test/wd/hub');
  });

  test('keeps URLs without credentials', () => {
    expect(sanitizeUrlForDisplay('https://hub.test/wd/hub')).toBe('https://hub.test/wd/hub');
  });

  test('omits the entire input if parsing fails', () => {
    expect(sanitizeUrlForDisplay('not-a-url https://alice:secret@hub.test')).toBe('[REDACTED_URL]');
  });
});

describe('redactUrlCredentials', () => {
  test.each([
    'alice@corp.test:p@ss@word',
    'alice@corp.test:demo%20pass',
    "alice:it'sSecret",
    'alice:p<ass>',
    'alice:p",ass',
    'alice:p","ass',
    'alice:demo[]pass',
    'alice:demo[1]pass',
    'alice:demo{}pass',
    'alice:demo%20pass',
    'alice:p@ss%20word',
    'alice:123%20456',
    'alice:123%20pass',
    'alice:123;key=value',
    'alice:123;role=admin',
    'alice:123 pass word',
    'alice:123 three word password',
    'alice:123 pass for work',
    'alice@corp.test:demo pass',
    'alice:demo pass',
    ':demo pass',
    'alice:123,rest=1',
    'alice:123.45',
    'alice:123",pass',
    'user;role=admin',
    'user,team=qa',
    ':demo%20pass',
    'alice:p%40ss',
  ])('removes %s from text and serialized fields', (credentials) => {
    const url = `https://${credentials}@hub.test`;
    const safe = 'https://[REDACTED]@hub.test';
    const message = (endpoint: string) => `request to "${endpoint}/wd/hub" failed`;
    const json = (endpoint: string) => JSON.stringify({url: endpoint, owner: 'alice@corp.test'});
    expect(redactUrlCredentials(url + ' failed for alice@corp.test')).toBe(safe + ' failed for alice@corp.test');
    expect(redactUrlCredentials(message(url))).toBe(message(safe));
    expect(redactUrlCredentials(json(url))).toBe(json(safe));
  });

  test.each([
    'alice.smith:123 pass word',
    'alice:4723 pass word',
    'alice:123 name=abc',
    'alice:123 pass word',
    'alice:p@ss word',
  ])('masks %s when the destination includes a path', (credentials) => {
    const message = (user: string) => `request to https://${user}@hub.test/wd/hub failed for bob@example.test`;
    expect(redactUrlCredentials(message(credentials))).toBe(message('[REDACTED]'));
    expect(redactUrlCredentials(JSON.stringify({message: message(credentials)}))).toBe(
      JSON.stringify({message: message('[REDACTED]')}),
    );
  });

  test.each(['?debug=1', '#status', ':4723?debug=1', ':4723#status'])(
    'masks a spaced password before a query or fragment (%s)',
    (suffix) => {
      const message = (user: string) => `request to https://${user}@hub.test${suffix} failed`;
      expect(redactUrlCredentials(message('alice:p@ss word'))).toBe(message('[REDACTED]'));
      expect(redactUrlCredentials(message('alice.smith:123 pass word'))).toBe(message('[REDACTED]'));
    },
  );

  test.each(['\n', '\r\n', '\t'])('preserves a separate contact across JSON whitespace (%j)', (separator) => {
    const json = (authority: string) =>
      JSON.stringify({message: `https://${authority}${separator}owner=bob@example.test`});
    expect(redactUrlCredentials(json('grid:4444'))).toBe(json('grid:4444'));
    expect(redactUrlCredentials(json('alice:p@ss@grid'))).toBe(json('[REDACTED]@grid'));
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
    'https://hub.test:4723 owner=bob@example.test',
    'https://hub.test:4723 (bob@example.test)',
    'http://grid:4723 email=bob@example.test',
    'http://grid:4444 owner=bob@example.test',
    'http://grid:4444 failed for bob@example.test',
    'http://grid:4444 failed for bob@example.test/path',
    'http://grid:4444 failed for bob@example.test?debug=1',
    'https://grid:4723, contact bob@example.test',
    'https://localhost:4444 failed for bob@example.test',
    'https://hub.test:443, bob@example.test',
    'https://grid:4444\ncontact bob@example.test',
    '{"url":"http://grid:4723","owner":"alice@corp.test"}',
    'request failed: {"url":"https://hub.test","owner":"alice@corp.test"}',
    '["https://hub.test","alice@corp.test"]',
    '["https://hub.test",null,"alice@corp.test"]',
    '[null,"https://hub.test","alice@corp.test"]',
    'https://hub.test:443, owner=alice@corp.test',
    'https://hub.test:443. Contact alice@corp.test',
  ])('leaves unrelated email addresses intact in %s', (message) => {
    expect(redactUrlCredentials(message)).toBe(message);
    const nested = JSON.stringify({error: message});
    expect(redactUrlCredentials(nested)).toBe(nested);
  });

  test.each(['owner=bob@example.test/path', 'email=bob@example.test?debug=1'])(
    'keeps a labeled contact after a credentialed URL (%s)',
    (contact) => {
      expect(redactUrlCredentials(`https://alice:pw@grid ${contact}`)).toBe(`https://[REDACTED]@grid ${contact}`);
    },
  );

  test('keeps a literal backslash distinct from JSON whitespace', () => {
    const input = JSON.stringify({url: 'https://alice:p\\nword@grid'});
    expect(redactUrlCredentials(input)).toBe(JSON.stringify({url: 'https://[REDACTED]@grid'}));
  });

  test('does not join a URL to an email across whitespace', () => {
    const message = 'request to https://grid:4723 bob@example.test';
    expect(redactUrlCredentials(message)).toBe(message);
  });

  test('keeps JSON array elements when whitespace precedes the comma', () => {
    const input = '["https://alice:pw@grid" ,"alice@corp.test"]';
    expect(redactUrlCredentials(input)).toBe('["https://[REDACTED]@grid" ,"alice@corp.test"]');
  });

  test.each([',owner=', ';email='])('masks ambiguous compact userinfo containing %s', (separator) => {
    const url = `https://user:p@ss${separator}alice@corp.test`;
    expect(redactUrlCredentials(url)).toBe('https://[REDACTED]@corp.test');
  });

  test.each([', owner=', '; email=', ' owner=', ' failed for '])('keeps the contact after a URL (%s)', (separator) => {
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
    expect(redactUrlCredentials('request failed: ' + input)).toBe('request failed: ' + expected);
    expect(redactUrlCredentials(JSON.stringify({error: input}))).toBe(JSON.stringify({error: expected}));
  });

  test('keeps credentials separate across URLs and preserves paths, queries and fragments', () => {
    const input = 'https://user:p@ss@hub.test/wd?owner=a@b then http://user:pw@localhost:4723#c@d';
    const expected = 'https://[REDACTED]@hub.test/wd?owner=a@b then http://[REDACTED]@localhost:4723#c@d';
    expect(redactUrlCredentials(input)).toBe(expected);
    expect(redactUrlCredentials(expected)).toBe(expected);
  });

  test.each([
    ['alice', '[::1]'],
    ['alice', '[::1]:4723'],
    ['alice', 'hub:4723'],
    ['alice', 'grid:4444'],
    ['alice:pw', 'hub'],
  ])('preserves neighboring text, JSON fields and array elements after %s@%s', (userInfo, host) => {
    const url = `http://${userInfo}@${host}`;
    const safe = `http://[REDACTED]@${host}`;
    const owner = 'bob@example.test';
    expect(redactUrlCredentials(`${url} failed for ${owner}`)).toBe(`${safe} failed for ${owner}`);
    expect(redactUrlCredentials(JSON.stringify({url, owner}))).toBe(JSON.stringify({url: safe, owner}));
    expect(redactUrlCredentials(JSON.stringify([url, null, owner]))).toBe(JSON.stringify([safe, null, owner]));
  });
});
