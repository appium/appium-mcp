import {once} from 'node:events';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';

import {expect, jest, test} from '@jest/globals';

// Keep local USB discovery out of the remote transport test on Node 22.
jest.unstable_mockModule('appium-ios-device', () => ({utilities: {getConnectedDevices: jest.fn()}}));
const {createSessionAction} = await import('../../../tools/session/create-session.js');
const {adapterFor} = await import('../../../drivers/adapter.js');
const {attachToRemoteSession} = await import('../../../utils/url.js');

test('recovers a dropped source response without replaying a concurrent click', async () => {
  let reads = 0;
  let clicks = 0;
  const server = createServer((request, response) => {
    request.on('end', () => {
      if (request.method === 'GET' && request.url === '/session/s/source') {
        reads++;
        if (reads === 2) {
          response.writeHead(200, {'content-type': 'application/json'});
          response.end(JSON.stringify({value: '<app/>'}));
          return;
        }
      } else if (request.method === 'POST' && request.url === '/session/s/element/e/click') {
        clicks++;
      }
      request.socket.destroy();
    });
    request.resume();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const {port} = server.address() as AddressInfo;
    const client = await attachToRemoteSession({
      remoteServerUrl: `http://127.0.0.1:${port}`,
      sessionId: 's',
      capabilities: {},
    });
    const commands = adapterFor(client);
    const [source, click] = await Promise.allSettled([commands.getPageSource(), commands.elementClick('e')]);
    expect(source).toEqual({status: 'fulfilled', value: '<app/>'});
    expect(click.status).toBe('rejected');
    expect(reads).toBe(2);
    expect(clicks).toBe(1);
  } finally {
    server.close();
  }
});

test('does not create another session when the server loses the response', async () => {
  const requests: string[] = [];
  const server = createServer((request) => {
    request.on('end', () => {
      // Simulate a server which committed the request before disconnecting.
      requests.push(`${request.method} ${request.url}`);
      request.socket.destroy();
    });
    request.resume();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const {port} = server.address() as AddressInfo;
    const result = await createSessionAction({
      platform: 'general',
      remoteServerUrl: `http://127.0.0.1:${port}`,
      capabilities: {platformName: 'Android'},
    });
    expect(result.isError).toBe(true);
    expect(requests).toEqual(['POST /session']);
  } finally {
    server.close();
  }
});
