import {createDriver, startChromium, type DriverOptions} from '../drivers/factory.js';
import {log} from '../logger.js';
import {setSession, setCurrentContext, type DriverInstance} from '../session-store.js';
import {resolveSessionCapabilities} from '../utils/embedded-capability-policy.js';
import {redactForLogging, sanitizeUrlForDisplay, toolErrorMessage} from '../utils/sensitive.js';
import {validateRemoteServerUrl} from '../utils/url.js';
import {
  type Capabilities,
  type DRIVER_MODE_PLATFORMS,
  buildAndroidCapabilities,
  buildIOSCapabilities,
  loadCapabilitiesConfig,
} from './capabilities.js';
import {getSelectedLocalDevice} from './device-selection.js';

/** Session creation inputs and optional per-tool registry for explicit reuse. */
export interface CreateSessionRequest {
  reusable?: WeakMap<DriverInstance, Capabilities>;
  platform: (typeof DRIVER_MODE_PLATFORMS)[number];
  capabilities?: Record<string, any>;
  remoteServerUrl?: string;
}

export class SessionInputError extends Error {}

export async function createChromiumSession() {
  const {driver, sessionId, capabilities} = await startChromium();
  try {
    await setSession(driver, sessionId, capabilities);
    setCurrentContext('CHROMIUM', sessionId, driver);
    return sessionId;
  } catch (error) {
    await driver.deleteSession(sessionId);
    throw error;
  }
}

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

/** Resolve the same policy and defaults on reuse without consuming a device selection. */
export async function resolveCapabilities(args: CreateSessionRequest, consumeSelection = true) {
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
    finalCapabilities = buildAndroidCapabilities(configured, custom, target.mode === 'remote', consumeSelection);
  } else if (platform === 'ios') {
    finalCapabilities = await buildIOSCapabilities(configured, custom, target.mode === 'remote');
  } else {
    finalCapabilities = {
      ...configured,
      ...custom,
    } as Capabilities;
  }

  return {target, finalCapabilities};
}

/** Create and register an owned driver session. */
export async function createSession(args: CreateSessionRequest) {
  const {platform, remoteServerUrl} = args;
  const {target, finalCapabilities} = await resolveCapabilities(args);
  log.info(`Creating new ${platform.toUpperCase()} session with capabilities:`, redactForLogging(finalCapabilities));

  if (remoteServerUrl) {
    try {
      validateRemoteServerUrl(remoteServerUrl, process.env.REMOTE_SERVER_URL_ALLOW_REGEX);
    } catch (err: unknown) {
      throw new SessionInputError(
        `Invalid remoteServerUrl "${sanitizeUrlForDisplay(remoteServerUrl)}". ${toolErrorMessage(err)} Pass a valid http(s) URL without a query or fragment, or omit remoteServerUrl to use the local embedded driver.`,
      );
    }
  }
  const options: DriverOptions = {...target, capabilities: finalCapabilities};
  try {
    // Keep the resolved request before the embedded driver assigns ephemeral ports.
    const original =
      args.reusable && platform === 'android' && target.mode === 'embedded'
        ? structuredClone(finalCapabilities)
        : undefined;
    const created = await createDriver(options);
    await setSession(
      created.driver,
      created.sessionId,
      created.capabilities,
      'owned',
      target.mode === 'remote' ? target.remoteServerUrl : undefined,
    );
    if (original) {
      args.reusable?.set(created.driver, original);
    }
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
