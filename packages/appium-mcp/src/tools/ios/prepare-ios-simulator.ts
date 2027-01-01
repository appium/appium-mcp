import path from 'node:path';

import {NativeSimctl} from '@appium/coresim';
import {fs} from '@appium/support';
import type {ContentResult, FastMCP} from 'fastmcp';
import {z} from 'zod';

import {IOSManager} from '../../devicemanager/ios-manager.js';
import {log} from '../../logger.js';
import {resolveAppiumMcpCachePath} from '../../utils/paths.js';
import {stringifyToolJson} from '../../utils/secret-masking.js';
import {textResult, toolErrorMessage} from '../tool-response.js';
import {downloadWda, wdaVersion} from './download-wda.js';

interface StepResult {
  status: 'completed' | 'skipped' | 'failed';
  detail: string;
}

interface PrepareResult {
  boot: StepResult;
  wda_download: StepResult;
  wda_install: StepResult;
  ready: boolean;
  udid: string;
  wdaAppPath?: string;
  capabilitiesHint?: Record<string, string | boolean>;
}

async function bootSimulator(udid: string): Promise<StepResult> {
  const simulators = await IOSManager.getInstance().listSimulators();
  const simulator = simulators.find((sim) => sim.udid === udid);
  if (!simulator) {
    throw new Error(`Simulator with UDID "${udid}" not found. Use select_device to get a valid UDID.`);
  }
  if (simulator.state === 'Booted') {
    return {status: 'skipped', detail: `${simulator.name} is already booted`};
  }
  log.info(`Booting simulator ${simulator.name} (${udid})...`);
  const device = new NativeSimctl();
  await device.bootDevice(udid);
  await device.waitForBoot(udid, {timeoutMs: 120000});
  return {status: 'completed', detail: `${simulator.name} booted successfully`};
}

async function getSimulatorArchitecture(udid: string): Promise<string> {
  const simulatorArchs = await new NativeSimctl().getEnv(udid, 'SIMULATOR_ARCHS');
  const archs = simulatorArchs.trim().split(/\s+/).filter(Boolean);
  if (!archs.length) {
    throw new Error(`No architectures reported for simulator ${udid}`);
  }
  const nativeArch = process.arch === 'x64' ? 'x86_64' : process.arch;
  return archs.includes(nativeArch) ? nativeArch : archs[0];
}

async function resolveWdaBundle(
  udid: string,
  platform: 'ios' | 'tvos',
  forceRefreshWda: boolean,
): Promise<{wdaAppPath: string; download: StepResult}> {
  const envAppPath = process.env.APPIUM_MCP_WDA_APP_PATH;
  if (envAppPath) {
    if (!envAppPath.endsWith('.app')) {
      throw new Error(`APPIUM_MCP_WDA_APP_PATH must point to a .app bundle, got: ${envAppPath}`);
    }
    if (!(await fs.hasAccess(path.join(envAppPath, 'Info.plist')))) {
      throw new Error(`APPIUM_MCP_WDA_APP_PATH points to a missing or incomplete WDA bundle: ${envAppPath}`);
    }
    if (forceRefreshWda) {
      log.warn('forceRefreshWda=true is ignored because APPIUM_MCP_WDA_APP_PATH is set');
    }
    const wdaAppPath = path.resolve(envAppPath);
    return {
      wdaAppPath,
      download: {status: 'skipped', detail: `Using WDA from APPIUM_MCP_WDA_APP_PATH: ${wdaAppPath}`},
    };
  }

  const arch = await getSimulatorArchitecture(udid);
  const bundleName = platform === 'tvos' ? 'WebDriverAgentRunner_tvOS-Runner.app' : 'WebDriverAgentRunner-Runner.app';
  const extractDir = resolveAppiumMcpCachePath('wda', wdaVersion, `extracted-${platform}-${arch}`);
  const wdaAppPath = path.join(extractDir, bundleName);

  if (!forceRefreshWda && (await fs.hasAccess(path.join(wdaAppPath, 'Info.plist')))) {
    return {
      wdaAppPath,
      download: {status: 'skipped', detail: `WDA v${wdaVersion} already cached at ${wdaAppPath}`},
    };
  }

  const downloaded = await downloadWda(extractDir, platform, 'sim', arch);
  return {
    wdaAppPath: downloaded,
    download: {status: 'completed', detail: `WDA v${wdaVersion} downloaded and extracted to ${downloaded}`},
  };
}

async function prepareSimulator({
  udid,
  platform,
  skipWda = false,
  forceRefreshWda = false,
}: z.infer<typeof prepareIosSimulatorSchema>): Promise<PrepareResult> {
  let boot: StepResult;
  try {
    boot = await bootSimulator(udid);
  } catch (error) {
    const skipped: StepResult = {status: 'skipped', detail: ''};
    return {
      udid,
      ready: false,
      boot: {status: 'failed', detail: toolErrorMessage(error)},
      wda_download: skipped,
      wda_install: skipped,
    };
  }

  if (skipWda) {
    const skipped: StepResult = {status: 'skipped', detail: 'skipWda=true'};
    return {udid, boot, ready: true, wda_download: skipped, wda_install: skipped};
  }

  try {
    const {wdaAppPath, download} = await resolveWdaBundle(udid, platform, forceRefreshWda);
    return {
      udid,
      boot,
      ready: true,
      wdaAppPath,
      wda_download: download,
      wda_install: {status: 'skipped', detail: 'XCUITest installs and starts WDA when the session is created.'},
      capabilitiesHint: {
        'appium:udid': udid,
        ...(platform === 'tvos' && {platformName: 'tvOS'}),
        'appium:usePreinstalledWDA': true,
        'appium:prebuiltWDAPath': wdaAppPath,
      },
    };
  } catch (error) {
    return {
      udid,
      boot,
      ready: false,
      wda_download: {status: 'failed', detail: toolErrorMessage(error)},
      wda_install: {status: 'skipped', detail: 'WDA download failed'},
    };
  }
}

// ── Tool registration ──

const prepareIosSimulatorSchema = z.object({
  udid: z.string().describe('The UDID of the iOS simulator to prepare. Use select_device to get this.'),
  platform: z
    .enum(['ios', 'tvos'])
    .optional()
    .default('ios')
    .describe('The simulator platform to download WDA for. Default is "ios". Use "tvos" for Apple TV simulators.'),
  skipWda: z
    .boolean()
    .optional()
    .describe('If true, only boot the simulator and omit WDA capabilities. Default: false.'),
  forceRefreshWda: z.boolean().optional().describe('If true, re-download WDA even if already cached. Default: false.'),
});

export default function prepareIosSimulator(server: FastMCP): void {
  server.addTool({
    name: 'prepare_ios_simulator',
    description:
      'Boot a local iOS/tvOS simulator and prepare the WDA bundle for XCUITest. ' +
      'When ready, pass capabilitiesHint as JSON in capabilities to appium_session_management action=create. ' +
      'XCUITest checks runtime support, installs and launches WDA at session creation. skipWda=true only boots. ' +
      'Set APPIUM_MCP_WDA_APP_PATH to use a local .app instead of downloading.',
    parameters: prepareIosSimulatorSchema,
    annotations: {
      readOnlyHint: false,
      openWorldHint: false,
    },
    execute: async (args: z.infer<typeof prepareIosSimulatorSchema>): Promise<ContentResult> => {
      if (process.platform !== 'darwin') {
        throw new Error('iOS simulator preparation is only supported on macOS');
      }

      return textResult(stringifyToolJson(await prepareSimulator(args)));
    },
  });
}
