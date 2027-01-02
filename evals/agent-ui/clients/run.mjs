import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {promisify} from 'node:util';

import {DOMParser} from '@xmldom/xmldom';
import xpath from 'xpath';

import {buttonXml} from '../screen.mjs';

const execute = promisify(execFile);
const clients = [
  [process.execPath, 'submit.mjs'],
  [process.env.PYTHON || 'python3', 'submit.py'],
  [process.env.RUBY || 'ruby', 'submit.rb'],
  ['java', 'Submit.java'],
];
const element = {'element-6066-11e4-a52e-4f735466cecf': 'button'};

// Minimal W3C endpoint. Every trial has a fresh server and an independent screen.
export async function trial([command, file, ...extra], label, locator, expectation = 'pass') {
  const missing = expectation === 'missing';
  const regression = expectation === 'regression';
  const expectedExit = {pass: 0, missing: 42, regression: 43}[expectation];
  assert.ok(Number.isInteger(expectedExit));
  const resultLabel = regression ? 'Rejected' : 'Done';
  assert.equal(locator.strategy, 'xpath');
  const state = {lookups: 0, clicks: 0, reads: 0, closed: false};
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    try {
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        assert.ok(raw.length <= 65536);
      }
      const route = req.method + ' ' + req.url;
      let value = null;
      switch (route) {
        case 'POST /session':
          value = {sessionId: 'test', capabilities: {browserName: 'chrome', platformName: 'android'}};
          break;
        case 'POST /session/test/elements':
        case 'POST /session/test/element': {
          const query = JSON.parse(raw);
          assert.equal(query.using, 'xpath');
          assert.equal(query.value, state.clicks ? '//*[@text="Done"]' : locator.selector);
          const xml = buttonXml(label, state.clicks > 0, resultLabel);
          const matches = xpath.select(query.value, new DOMParser().parseFromString(xml, 'application/xml'));
          state.lookups++;
          value = matches.map(() => element);
          if (route.endsWith('/element')) {
            if (value.length === 0) {
              res.writeHead(404);
              res.end(
                JSON.stringify({value: {error: 'no such element', message: 'No matching element', stacktrace: ''}}),
              );
              return;
            }
            assert.equal(value.length, 1);
            value = value[0];
          }
          break;
        }
        case 'POST /session/test/element/button/click':
          state.clicks++;
          break;
        case 'GET /session/test/element/button/text':
          state.reads++;
          value = state.clicks ? resultLabel : label;
          break;
        case 'DELETE /session/test':
          state.closed = true;
          break;
        default:
          throw Error('Unexpected command ' + route);
      }
      res.end(JSON.stringify({value}));
    } catch (error) {
      res.writeHead(500);
      res.end(JSON.stringify({value: {error: 'unknown error', message: error.message, stacktrace: ''}}));
    }
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const url = 'http://127.0.0.1:' + server.address().port;
    let exit = 0;
    try {
      await execute(command, [file, url, locator.selector, ...extra], {
        cwd: new URL('.', import.meta.url),
        timeout: 30000,
      });
    } catch (error) {
      // Process errors can include the full command and generated source.
      exit = error.code;
    }
    assert.equal(exit, expectedExit);
    assert.deepEqual(state, {
      lookups: missing ? 1 : 2,
      clicks: missing ? 0 : 1,
      reads: missing || regression ? 0 : 1,
      closed: true,
    });
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

export async function runClients(original, replacement) {
  for (const client of clients) {
    await trial(client, 'Submit', original);
    await trial(client, 'Send', original, 'missing');
    await trial(client, 'Send', replacement);
    console.log(client[1], 'passed, missing, repaired');
  }
}
