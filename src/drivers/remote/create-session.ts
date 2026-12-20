import WebDriver from 'webdriver';

import log from '../../logger.js';
import type {Capabilities} from '../../session/capabilities.js';
import {readBooleanEnv} from '../../utils/env.js';
import {getPortFromUrl} from '../../utils/url.js';
import {withQuietWebDriverLogging} from '../../utils/webdriver-client-options.js';
import {identifyDriver} from '../identity.js';

export async function createRemoteSession(remoteServerUrl: string, finalCapabilities: Capabilities) {
  const remoteUrl = new URL(remoteServerUrl);
  const protocol = remoteUrl.protocol.replace(':', '');
  const port = getPortFromUrl(remoteUrl);
  const user = remoteUrl.username ? decodeURIComponent(remoteUrl.username) : undefined;
  const key = remoteUrl.password ? decodeURIComponent(remoteUrl.password) : undefined;
  log.info(`Sending capabilities to remote server: ${protocol}://${remoteUrl.hostname}:${port}${remoteUrl.pathname}`);
  const client = await WebDriver.newSession(
    withQuietWebDriverLogging({
      protocol,
      hostname: remoteUrl.hostname,
      port,
      path: remoteUrl.pathname,
      ...(user && key ? {user, key} : {}),
      capabilities: finalCapabilities,
      enableDirectConnect: readBooleanEnv('REMOTE_SERVER_ENABLE_DIRECT_CONNECT', true),
    }),
  );

  return {driver: identifyDriver(client, 'remote'), sessionId: client.sessionId, capabilities: finalCapabilities};
}
