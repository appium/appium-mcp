import {once} from 'node:events';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';

import {expect, jest, test} from '@jest/globals';

// Keep local USB discovery out of the remote transport test on Node 22.
jest.unstable_mockModule('appium-ios-device', () => ({utilities: {getConnectedDevices: jest.fn()}}));
const {createSessionAction} = await import('../../../tools/session/create-session.js');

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
