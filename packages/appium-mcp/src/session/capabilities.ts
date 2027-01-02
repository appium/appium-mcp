import {fs} from '@appium/support';

import {IOSManager} from '../devicemanager/ios-manager.js';
import {log} from '../logger.js';
import {
  acceptsEmptySetting,
  expandAppiumOptions,
  prepareRemoteDriverOptions,
} from '../utils/embedded-driver-options.js';
import {toolErrorMessage} from '../utils/sensitive.js';
import {clearSelectedDevice, getSelectedLocalDevice, selectLocalDevice} from './device-selection.js';
import type {Capabilities} from './types.js';

export type {Capabilities};

/**
 * What driver should the appium-mcp session management tool create and manage.
 * 'ios' and 'android' create sessions with the embedded Appium drivers inside this MCP server.
 * 'general' is for remote servers only and just passes the capabilities through as-is without adding any defaults,
 * so it's up to the user to specify the correct driver in their capabilities (e.g., Windows, macOS, custom).
 *
 */
export const DRIVER_MODE_PLATFORMS = ['ios', 'android', 'general'] as const;

interface CapabilitiesConfig {
  android: Record<string, any> | null;
  ios: Record<string, any> | null;
  general: Record<string, any> | null;
}

/**
 * Remove empty string values from capabilities object
 */
export function filterEmptyCapabilities(capabilities: Capabilities, platform?: 'android' | 'ios'): Capabilities {
  const filtered = {...capabilities};
  Object.keys(filtered).forEach((key) => {
    if (filtered[key] === '' && !(platform && acceptsEmptySetting(key, platform))) {
      delete filtered[key];
    }
  });
  return filtered;
}

/**
 * Build Android capabilities by merging defaults, config, device selection, and custom capabilities
 */
export function buildAndroidCapabilities(
  configCaps: Record<string, any>,
  customCaps: Record<string, any> | undefined,
  isRemoteServer: boolean,
  consumeSelection = true,
): Capabilities {
  const givenUdid = customCaps?.['appium:udid'] || configCaps['appium:udid'];
  const selectedLocalDevice = getSelectedLocalDevice();
  const selectedDeviceUdid =
    !isRemoteServer && !givenUdid && selectedLocalDevice?.platform === 'android' ? selectedLocalDevice.udid : undefined;

  const defaultCaps: Capabilities = {
    platformName: 'Android',
    'appium:automationName': 'UiAutomator2',
    'appium:deviceName': 'Android Device',
  };

  const additionalCaps = {
    'appium:autoGrantPermissions': true,
    'appium:newCommandTimeout': 300,
  };

  const capabilities = {
    ...defaultCaps,
    ...additionalCaps,
    ...configCaps,
    ...(selectedDeviceUdid && {'appium:udid': selectedDeviceUdid}),
    ...customCaps,
  };

  if (capabilities['appium:udid'] === '') {
    const fallbackUdid = configCaps['appium:udid'] || selectedDeviceUdid;
    if (fallbackUdid) {
      capabilities['appium:udid'] = fallbackUdid;
    }
  }

  if (consumeSelection && !isRemoteServer && selectedLocalDevice?.platform === 'android') {
    // clear the selected device since we're now using it to create a session,
    // so it doesn't affect future session creations that don't specify a device.
    // Clearing it later would cause race conditions if multiple session creations happen in parallel.
    clearSelectedDevice();
  }

  const filtered = filterEmptyCapabilities(capabilities, isRemoteServer ? 'android' : undefined);
  return isRemoteServer ? prepareRemoteDriverOptions(filtered, 'android') : filtered;
}

/**
 * Validate iOS device selection when multiple devices are available
 */
async function validateIOSDeviceSelection(
  deviceType: 'simulator' | 'real' | null,
  selectedDevice?: string,
): Promise<void> {
  if (!deviceType) {
    return;
  }

  const iosManager = IOSManager.getInstance();
  const devices = await iosManager.getDevicesByType(deviceType);

  if (devices.length > 1) {
    if (!selectedDevice) {
      throw new Error(
        `Multiple iOS ${deviceType === 'simulator' ? 'simulators' : 'devices'} found (${devices.length}). Use select_device with platform=ios and iosDeviceType=${deviceType} to choose one, then call appium_session_management with action=create.`,
      );
    }
  }
}

/**
 * Build iOS capabilities by merging defaults, config, device selection, and custom capabilities
 */
export async function buildIOSCapabilities(
  configCaps: Record<string, any>,
  customCaps: Record<string, any> | undefined,
  isRemoteServer: boolean,
): Promise<Capabilities> {
  const selectedLocalDevice = getSelectedLocalDevice();
  const selectedIOSDevice = !isRemoteServer && selectedLocalDevice?.platform === 'ios' ? selectedLocalDevice : null;

  // Expand each source before merging so session options only override matching config keys.
  const expandedConfig = isRemoteServer ? configCaps : expandAppiumOptions(configCaps);
  const expandedCustom = isRemoteServer ? customCaps : expandAppiumOptions(customCaps);
  const requestedCaps = {...expandedConfig, ...expandedCustom};
  if (requestedCaps['appium:udid'] === '') {
    const fallbackUdid = expandedConfig['appium:udid'] || selectedIOSDevice?.udid;
    if (fallbackUdid) {
      requestedCaps['appium:udid'] = fallbackUdid;
    }
  }
  const usePreinstalledWDA = requestedCaps['appium:usePreinstalledWDA'];
  const webDriverAgentUrl = requestedCaps['appium:webDriverAgentUrl'];
  if (!isRemoteServer && usePreinstalledWDA && webDriverAgentUrl) {
    throw new Error(
      'Choose either appium:webDriverAgentUrl for an external WDA or the preinstalled WDA capabilities. Check CAPABILITIES_CONFIG as well.',
    );
  }

  const deviceType = selectedIOSDevice?.type || null;
  if (selectedIOSDevice) {
    // Reserve the selection before discovery yields to another create/select call.
    clearSelectedDevice();
    try {
      await validateIOSDeviceSelection(deviceType, selectedIOSDevice.udid);
    } catch (error) {
      if (!getSelectedLocalDevice()) {
        selectLocalDevice(selectedIOSDevice);
      }
      throw error;
    }
  }

  const selectedDeviceInfo = selectedIOSDevice?.info;

  log.debug('Selected device info:', selectedDeviceInfo);

  const useSimulatorWdaDefaults = deviceType === 'simulator' && !usePreinstalledWDA && !webDriverAgentUrl;
  const capabilities: Capabilities = {
    platformName: 'iOS',
    'appium:automationName': 'XCUITest',
    'appium:deviceName': selectedDeviceInfo?.name || 'iPhone Simulator',
    'appium:newCommandTimeout': 300,
    ...(useSimulatorWdaDefaults && {
      'appium:usePrebuiltWDA': true,
      'appium:wdaStartupRetries': 4,
      'appium:wdaStartupRetryInterval': 20000,
    }),
    ...(selectedDeviceInfo?.platform?.trim() && {'appium:platformVersion': selectedDeviceInfo.platform}),
    ...(selectedIOSDevice && {'appium:udid': selectedIOSDevice.udid}),
    ...requestedCaps,
  };

  const filtered = filterEmptyCapabilities(capabilities, 'ios');
  return isRemoteServer ? prepareRemoteDriverOptions(filtered, 'ios') : filtered;
}

/**
 * Load capabilities configuration from file if specified in environment
 */
export async function loadCapabilitiesConfig(embedded: boolean): Promise<CapabilitiesConfig> {
  const configPath = process.env.CAPABILITIES_CONFIG;
  if (!configPath) {
    return {android: {}, ios: {}, general: {}};
  }

  let config: CapabilitiesConfig;
  try {
    if (!(await fs.hasAccess(configPath))) {
      throw new Error(`Capabilities config does not exist or is not accessible: ${configPath}`);
    }
    const configContent = await fs.readFile(configPath, 'utf8');
    config = JSON.parse(configContent);
  } catch (error: unknown) {
    if (embedded) {
      throw new Error(`Failed to load CAPABILITIES_CONFIG: ${toolErrorMessage(error)}`, {cause: error});
    }
    log.warn(`Failed to parse capabilities config: ${toolErrorMessage(error)}`);
    return {android: {}, ios: {}, general: {}};
  }
  if (Object.hasOwn(config, '$toolInput') || Object.hasOwn(config.general ?? {}, '$toolInput')) {
    throw new Error('Place CAPABILITIES_CONFIG $toolInput under android or ios.');
  }
  return config;
}
