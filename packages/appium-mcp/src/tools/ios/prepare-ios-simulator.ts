import path from 'node:path';

import {NativeSimctl} from '@appium/coresim';
import {fs} from '@appium/support';
import type {ContentResult, FastMCP} from 'fastmcp';
import {z} from 'zod';

import {IOSManager} from '../../devicemanager/ios-manager.js';
import {log} from '../../logger.js';
import {resolveAppiumMcpCachePath} from '../../utils/paths.js';
import {textResult} from '../tool-response.js';
import {downloadWda, wdaVersion} from './download-wda.js';

type StepStatus = 'completed' | 'skipped' | 'failed';

interface StepResult {
  status: StepStatus;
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

async function getSimulatorArchitecture(simulatorUdid: string): Promise<string[]> {
  const value = await new NativeSimctl().getEnv(simulatorUdid, 'SIMULATOR_ARCHS');
  const archs = value.trim().split(/\s+/).filter(Boolean);
  if (archs.length === 0) {
    throw new Error(`No architectures reported for simulator ${simulatorUdid}`);
  }
  return archs;
}

async function resolveWdaAppPath(
  simulatorUdid: string,
  forceRefreshWda: boolean,
  platform: 'ios' | 'tvos' = 'ios',
): Promise<{
  wdaAppPath: string;
  version: string;
  source: 'env' | 'cache' | 'download';
}> {
  // Provide a way to override the WDA app path via an env variable (useful in environments where external downloads are blocked)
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
    return {
      wdaAppPath: path.resolve(envAppPath),
      version: 'user-provided',
      source: 'env',
    };
  }

  const archs = await getSimulatorArchitecture(simulatorUdid);
  const nativeArch = process.arch === 'x64' ? 'x86_64' : process.arch;
  const archStr = archs.includes(nativeArch) ? nativeArch : archs[0];
  const artifactPrefix = platform === 'tvos' ? 'WebDriverAgentRunner_tvOS' : 'WebDriverAgentRunner';

  const extractDir = resolveAppiumMcpCachePath('wda', wdaVersion, `extracted-${platform}-${archStr}`);
  const wdaAppPath = path.join(extractDir, `${artifactPrefix}-Runner.app`);
  if (!forceRefreshWda && (await fs.hasAccess(path.join(wdaAppPath, 'Info.plist')))) {
    return {wdaAppPath, version: wdaVersion, source: 'cache'};
  }

  const downloaded = await downloadWda(extractDir, platform, 'sim', archStr);
  return {wdaAppPath: downloaded, version: wdaVersion, source: 'download'};
}

async function prepareSimulator(
  udid: string,
  skipWda: boolean,
  forceRefreshWda: boolean,
  platform: 'ios' | 'tvos' = 'ios',
): Promise<PrepareResult> {
  const result: PrepareResult = {
    boot: {status: 'skipped', detail: ''},
    wda_download: {status: 'skipped', detail: ''},
    wda_install: {status: 'skipped', detail: ''},
    ready: false,
    udid,
  };

  // ── Step 1: Boot simulator ──
  let runtimeVersion: string | undefined;
  try {
    const iosManager = IOSManager.getInstance();
    const simulators = await iosManager.listSimulators();
    const simulator = simulators.find((sim) => sim.udid === udid);

    if (!simulator) {
      result.boot = {
        status: 'failed',
        detail: `Simulator with UDID "${udid}" not found. Use select_device to get a valid UDID.`,
      };
      return result;
    }

    runtimeVersion = simulator.platform;
    if (simulator.state === 'Booted') {
      result.boot = {
        status: 'skipped',
        detail: `${simulator.name} is already booted`,
      };
    } else {
      log.info(`Booting simulator ${simulator.name} (${udid})...`);
      const device = new NativeSimctl();
      await device.bootDevice(udid);
      await device.waitForBoot(udid, {timeoutMs: 120000});
      result.boot = {
        status: 'completed',
        detail: `${simulator.name} booted successfully`,
      };
    }
  } catch (error: any) {
    result.boot = {status: 'failed', detail: error.message};
    return result;
  }

  if (skipWda) {
    result.wda_download = {status: 'skipped', detail: 'skipWda=true'};
    result.wda_install = {status: 'skipped', detail: 'skipWda=true'};
    result.ready = true;
    return result;
  }

  if (runtimeVersion && Number.parseInt(runtimeVersion, 10) < 17) {
    result.wda_download.detail =
      'Preinstalled WDA requires iOS/tvOS 17+. Use skipWda=true with your own WDA configuration.';
    result.wda_install.detail = 'Unsupported simulator runtime';
    return result;
  }

  // ── Step 2: Download WDA ──
  let wdaAppPath: string;
  try {
    const resolved = await resolveWdaAppPath(udid, forceRefreshWda, platform);
    wdaAppPath = resolved.wdaAppPath;
    result.wdaAppPath = wdaAppPath;

    if (resolved.source === 'download') {
      result.wda_download = {
        status: 'completed',
        detail: `WDA v${resolved.version} downloaded and extracted to ${wdaAppPath}`,
      };
    } else if (resolved.source === 'cache') {
      result.wda_download = {
        status: 'skipped',
        detail: `WDA v${resolved.version} already cached at ${wdaAppPath}`,
      };
    } else {
      result.wda_download = {
        status: 'skipped',
        detail: `Using WDA from APPIUM_MCP_WDA_APP_PATH: ${wdaAppPath}`,
      };
    }
  } catch (error: any) {
    result.wda_download = {status: 'failed', detail: error.message};
    result.wda_install = {
      status: 'skipped',
      detail: 'WDA download failed',
    };
    return result;
  }

  // Keep WDA installation, launch, readiness and teardown in one driver session.
  result.capabilitiesHint = {
    'appium:udid': udid,
    ...(platform === 'tvos' && {platformName: 'tvOS'}),
    'appium:usePreinstalledWDA': true,
    'appium:prebuiltWDAPath': wdaAppPath,
  };
  result.wda_install.detail = 'XCUITest installs and starts WDA when the session is created.';
  result.ready = true;
  return result;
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
      'Boot a local iOS/tvOS simulator and prepare the WDA bundle for XCUITest (iOS/tvOS 17+). ' +
      'When ready, pass capabilitiesHint as JSON in capabilities to appium_session_management action=create. ' +
      'XCUITest installs and launches WDA at session creation. skipWda=true only boots. ' +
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

      const {udid, platform, skipWda = false, forceRefreshWda = false} = args;

      log.info(`Preparing ${platform} simulator ${udid} (skipWda=${skipWda}, forceRefreshWda=${forceRefreshWda})`);

      const result = await prepareSimulator(udid, skipWda, forceRefreshWda, platform);

      return textResult(JSON.stringify(result));
    },
  });
}
