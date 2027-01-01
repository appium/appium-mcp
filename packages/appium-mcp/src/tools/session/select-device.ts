import type {ContentResult} from 'fastmcp';
import {z} from 'zod';

/**
 * Tool to select a specific device when multiple devices are available
 */
import {ADBManager} from '../../devicemanager/adb-manager.js';
import {IOSManager} from '../../devicemanager/ios-manager.js';
import {log} from '../../logger.js';
import {SelectedLocalDevice, selectLocalDevice} from '../../session/device-selection.js';
import {createUIResource, createDevicePickerUI, addUIResourceToResponse} from '../../ui/mcp-ui-utils.js';
import {stringifyToolJson} from '../../utils/secret-masking.js';
import {errorResult, textResult, toolErrorMessage} from '../tool-response.js';

type DevicesOk = {ok: true; devices: any[]};

type DevicesFail = {ok: false; result: ContentResult};

type SelectIOSOk = {ok: true; device: SelectedLocalDevice};

type SelectIOSFail = {ok: false; result: ContentResult};

export default function selectDevice(server: any): void {
  server.addTool({
    name: 'select_device',
    description:
      'Discover/select a LOCAL device. Ask for platform if unknown; one device is auto-selected. ' +
      'For multiple devices, ask the user to choose, then pass deviceUdid. ' +
      'Next: prepare_ios_simulator for iOS simulators, then appium_session_management action=create. ' +
      'Skip for REMOTE servers: pass device capabilities (appium:deviceName/appium:udid) and the user-provided remoteServerUrl to session creation.',
    parameters: z
      .object({
        platform: z.enum(['ios', 'android']).describe('Platform chosen by the user.'),
        iosDeviceType: z.enum(['simulator', 'real']).optional().describe('Required for ios: simulator or real device.'),
        deviceUdid: z.string().optional().describe('User-selected UDID. Omit to discover devices.'),
      })
      .refine((data) => data.platform !== 'ios' || data.iosDeviceType !== undefined, {
        message: "iosDeviceType ('simulator' or 'real') is required when platform is 'ios'",
        path: ['iosDeviceType'],
      }),
    annotations: {
      readOnlyHint: false,
      openWorldHint: false,
    },
    execute: async (args: any, _context: any): Promise<ContentResult> => {
      try {
        const {platform, iosDeviceType, deviceUdid} = args;

        if (platform === 'android') {
          return await handleAndroidDeviceSelection(deviceUdid);
        }
        if (platform === 'ios') {
          return await handleIOSDeviceSelection(iosDeviceType, deviceUdid);
        }
        return errorResult(`Invalid platform '${String(platform)}'. Use platform='android' or platform='ios'.`);
      } catch (error: unknown) {
        log.error('Error selecting device:', error);
        return errorResult(`Failed to select device. ${toolErrorMessage(error)}`);
      }
    },
  });
}

/**
 * Get and validate Android devices
 */
async function getAndroidDevices(): Promise<DevicesOk | DevicesFail> {
  const adb = await ADBManager.getInstance().initialize();
  const devices = await adb.getConnectedDevices();

  if (devices.length === 0) {
    return {
      ok: false,
      result: errorResult(
        'No Android devices or emulators found. Connect a USB device with USB debugging enabled, or start an Android emulator, then call select_device again with platform=android.',
      ),
    };
  }

  return {ok: true, devices};
}

/**
 * Validate and select Android device by UDID
 */
function selectAndroidDevice(deviceUdid: string, devices: any[]): ContentResult | SelectedLocalDevice {
  const selectedDevice = devices.find((d) => d.udid === deviceUdid);
  if (!selectedDevice) {
    return errorResult(
      `Device with UDID "${deviceUdid}" not found. Available devices: ${devices.map((d) => d.udid).join(', ')}. Call select_device again with deviceUdid set to one of these values.`,
    );
  }

  log.info(`Device selected: ${deviceUdid}`);
  return selectLocalDevice(new SelectedLocalDevice(deviceUdid, 'android', null, selectedDevice));
}

/**
 * Format device selection response for Android
 */
function formatAndroidSelectionResponse(deviceUdid: string): ContentResult {
  return textResult(
    stringifyToolJson(
      {
        message: `✅ Device selected: ${deviceUdid}`,
        instructions: '🚀 You can now create a session by calling appium_session_management with action=create and:',
        platform: 'android',
        capabilities: {
          'appium:udid': deviceUdid,
        },
      },
      2,
    ),
  );
}

/**
 * Format device list response for Android
 */
function formatAndroidListResponse(devices: any[]): ContentResult {
  const deviceList = devices.map((device, index) => `  ${index + 1}. ${device.udid}`).join('\n');

  const textResponse = textResult(
    `📱 Available Android devices/emulators (${devices.length}):\n${deviceList}\n\n⚠️ IMPORTANT: Please ask the user which device they want to use.\n\nOnce the user selects a device, call this tool again with the deviceUdid parameter set to their chosen device UDID.`,
  );

  // Add interactive UI picker
  return addUIResourceToResponse(textResponse, () =>
    createUIResource(`ui://appium-mcp/device-picker/android-${Date.now()}`, createDevicePickerUI(devices, 'android')),
  );
}

/**
 * Get and validate iOS devices by type
 */
async function getIOSDevices(iosDeviceType: 'simulator' | 'real'): Promise<DevicesOk | DevicesFail> {
  const iosManager = IOSManager.getInstance();
  const devices = await iosManager.getDevicesByType(iosDeviceType);

  if (devices.length === 0) {
    return {
      ok: false,
      result: errorResult(
        `No iOS ${iosDeviceType === 'simulator' ? 'simulators' : 'devices'} found. Start a simulator in Xcode, or connect a real device with Developer Mode enabled, then call select_device again with platform=ios and iosDeviceType=${iosDeviceType}.`,
      ),
    };
  }

  return {ok: true, devices};
}

/**
 * Validate and select iOS device by UDID
 */
function selectIOSDevice(
  deviceUdid: string,
  devices: any[],
  iosDeviceType: 'simulator' | 'real',
): SelectIOSOk | SelectIOSFail {
  const selectedDevice = devices.find((d) => d.udid === deviceUdid);
  if (!selectedDevice) {
    const deviceList = devices.map((d) => `${d.name} (${d.udid})`).join(', ');
    return {
      ok: false,
      result: errorResult(
        `Device with UDID "${deviceUdid}" not found. Available devices: ${deviceList}. Call select_device again with deviceUdid set to one of these values.`,
      ),
    };
  }

  log.info(`iOS ${iosDeviceType} selected: ${selectedDevice.name} (${deviceUdid})`);
  const selectedLocalDevice = selectLocalDevice(
    new SelectedLocalDevice(deviceUdid, 'ios', iosDeviceType, selectedDevice),
  );
  return {
    ok: true,
    device: selectedLocalDevice,
  };
}

/**
 * Format device selection response for iOS
 */
function formatIOSSelectionResponse(deviceName: string, deviceUdid: string): ContentResult {
  return textResult(
    stringifyToolJson(
      {
        message: `✅ Device selected: ${deviceName} (${deviceUdid})`,
        instructions:
          'Use prepare_ios_simulator to boot the simulator and prepare WDA, or appium_prepare_ios_real_device for a real device. Pass capabilitiesHint when creating the session.',
        platform: 'ios',
        capabilities: {
          'appium:udid': deviceUdid,
        },
      },
      2,
    ),
  );
}

/**
 * Format device list response for iOS
 */
function formatIOSListResponse(devices: any[], iosDeviceType: 'simulator' | 'real'): ContentResult {
  const deviceList = devices
    .map(
      (device, index) => `  ${index + 1}. ${device.name} (${device.udid})${device.state ? ` - ${device.state}` : ''}`,
    )
    .join('\n');

  const textResponse = textResult(
    `📱 Available iOS ${iosDeviceType === 'simulator' ? 'simulators' : 'devices'} (${devices.length}):\n${deviceList}\n\n⚠️ IMPORTANT: Please ask the user which device they want to use.\n\nOnce the user selects a device, call this tool again with the deviceUdid parameter set to their chosen device UDID.`,
  );

  // Add interactive UI picker
  return addUIResourceToResponse(textResponse, () =>
    createUIResource(
      `ui://appium-mcp/device-picker/ios-${iosDeviceType}-${Date.now()}`,
      createDevicePickerUI(devices, 'ios', iosDeviceType),
    ),
  );
}

/**
 * Handle Android device selection
 */
async function handleAndroidDeviceSelection(deviceUdid?: string): Promise<ContentResult> {
  const listed = await getAndroidDevices();
  if (!listed.ok) {
    return listed.result;
  }
  const {devices} = listed;

  if (deviceUdid) {
    const selected = selectAndroidDevice(deviceUdid, devices);
    if (!(selected instanceof SelectedLocalDevice)) {
      return selected;
    }
    return formatAndroidSelectionResponse(deviceUdid);
  }

  // Auto-select when only one device is available
  if (devices.length === 1) {
    const selected = selectAndroidDevice(devices[0].udid, devices);
    if (!(selected instanceof SelectedLocalDevice)) {
      return selected;
    }
    return formatAndroidSelectionResponse(devices[0].udid);
  }

  return formatAndroidListResponse(devices);
}

/**
 * Handle iOS device selection
 */
async function handleIOSDeviceSelection(
  iosDeviceType: 'simulator' | 'real' | undefined,
  deviceUdid?: string,
): Promise<ContentResult> {
  const iosManager = IOSManager.getInstance();
  if (!iosManager.isMac()) {
    return errorResult('iOS device selection requires macOS with Xcode installed.');
  }

  if (!iosDeviceType) {
    return errorResult(
      "iosDeviceType is required when platform=ios. Pass iosDeviceType='simulator' or iosDeviceType='real'.",
    );
  }

  const listed = await getIOSDevices(iosDeviceType);
  if (!listed.ok) {
    return listed.result;
  }
  const {devices} = listed;

  if (deviceUdid) {
    const selected = selectIOSDevice(deviceUdid, devices, iosDeviceType);
    if (!selected.ok) {
      return selected.result;
    }
    return formatIOSSelectionResponse(selected.device.info.name, deviceUdid);
  }

  // Auto-select when only one device is available
  if (devices.length === 1) {
    const selected = selectIOSDevice(devices[0].udid, devices, iosDeviceType);
    if (!selected.ok) {
      return selected.result;
    }
    return formatIOSSelectionResponse(selected.device.info.name, devices[0].udid);
  }

  return formatIOSListResponse(devices, iosDeviceType);
}
