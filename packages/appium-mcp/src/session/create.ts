import {createDriver, type DriverOptions} from '../drivers/factory.js';
import {log} from '../logger.js';
import {setSession} from '../session-store.js';
import {resolveSessionCapabilities} from '../utils/embedded-capability-policy.js';
import {redactForLogging, redactUrlCredentials, toolErrorMessage} from '../utils/sensitive.js';
import {validateRemoteServerUrl} from '../utils/url.js';
import {
  type Capabilities,
  type DRIVER_MODE_PLATFORMS,
  buildAndroidCapabilities,
  buildIOSCapabilities,
  loadCapabilitiesConfig,
} from './capabilities.js';
import {getSelectedLocalDevice} from './device-selection.js';

export interface CreateSessionRequest {
  platform: (typeof DRIVER_MODE_PLATFORMS)[number];
  capabilities?: Record<string, any>;
  remoteServerUrl?: string;
}

export class SessionInputError extends Error {}

export function resolveTarget(platform: CreateSessionRequest['platform'], remoteServerUrl?: string) {
  if (remoteServerUrl) {
    return {mode: 'remote', remoteServerUrl} as const;
  }
  if (platform === 'general') {
    throw new SessionInputError('platform=general requires remoteServerUrl.');
  }
  const selectedPlatform = getSelectedLocalDevice()?.platform;
  if (selectedPlatform && selectedPlatform !== platform) {
    throw new SessionInputError(`platform=${platform} does not match select_device (platform=${selectedPlatform}).`);
  }
  return {mode: 'embedded', platform} as const;
}

export async function createSession(args: CreateSessionRequest) {
  const {platform, capabilities: customCapabilities, remoteServerUrl} = args;
  const target = resolveTarget(platform, remoteServerUrl);
  let resolved: ReturnType<typeof resolveSessionCapabilities>;
  try {
    const config = await loadCapabilitiesConfig(target.mode === 'embedded');
    resolved = resolveSessionCapabilities(config[platform], customCapabilities, target.mode === 'embedded');
  } catch (error: unknown) {
    throw new SessionInputError(toolErrorMessage(error));
  }
  let finalCapabilities: Capabilities;
  const {defaults: configured, custom} = resolved;
  if (platform === 'android') {
    finalCapabilities = buildAndroidCapabilities(configured, custom, target.mode === 'remote');
  } else if (platform === 'ios') {
    finalCapabilities = await buildIOSCapabilities(configured, custom, target.mode === 'remote');
  } else {
    finalCapabilities = {
      ...configured,
      ...custom,
    } as Capabilities;
  }

  log.info(
    `Creating new ${platform.toUpperCase()} session with capabilities:`,
    JSON.stringify(redactForLogging(finalCapabilities), null, 2),
  );

  if (remoteServerUrl) {
    try {
      validateRemoteServerUrl(remoteServerUrl, process.env.REMOTE_SERVER_URL_ALLOW_REGEX);
    } catch (err: unknown) {
      throw new SessionInputError(
        `Invalid remoteServerUrl "${redactUrlCredentials(remoteServerUrl)}". ${toolErrorMessage(err)} Pass a valid http(s) URL without a query or fragment, or omit remoteServerUrl to use the local embedded driver.`,
      );
    }
  }
  const options: DriverOptions = {...target, capabilities: finalCapabilities};
  try {
    const created = await createDriver(options);
    await setSession(
      created.driver,
      created.sessionId,
      created.capabilities,
      'owned',
      target.mode === 'remote' ? target.remoteServerUrl : undefined,
    );
    return created;
  } catch (error) {
    throw new SessionCreationError(error, finalCapabilities);
  }
}

export class SessionCreationError extends Error {
  constructor(
    cause: unknown,
    readonly capabilities: Capabilities,
  ) {
    super(toolErrorMessage(cause), {cause});
  }
}
