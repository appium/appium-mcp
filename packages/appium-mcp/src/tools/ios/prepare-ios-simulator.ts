import path from 'node:path';

import {NativeSimctl} from '@appium/coresim';
import {fs, plist} from '@appium/support';
/**
 * Single-call tool to prepare an iOS simulator for Appium testing.
 * Chains: boot simulator → download WDA → install & launch WDA.
 * Each step checks preconditions and skips if already satisfied.
 */
import type {ContentResult, FastMCP} from 'fastmcp';
import {z} from 'zod';

import {IOSManager} from '../../devicemanager/ios-manager.js';
import {log} from '../../logger.js';
import {resolveAppiumMcpCachePath} from '../../utils/paths.js';
import {findFreePort, releaseReservedPort} from '../../utils/ports.js';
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
  wdaLocalPort?: number;
  webDriverAgentUrl?: string;
  capabilitiesHint?: Record<string, any>;
}

// The runner's own Info.plist always says 1.0. Only the embedded library carries the WDA version.
const WDA_LIB_MANIFEST = 'PlugIns/*.xctest/Frameworks/WebDriverAgentLib*.framework/Info.plist';

// ── Filesystem helpers ──

interface WDAState {
  installed: boolean;
  running: boolean;
}

async function fileExists(filePath: string): Promise<boolean> {
  return await fs.hasAccess(filePath);
}

async function getSimulatorArchitecture(simulatorUdid: string): Promise<string[]> {
  const value = await new NativeSimctl().getEnv(simulatorUdid, 'SIMULATOR_ARCHS');
  const archs = value.trim().split(/\s+/).filter(Boolean);
  if (archs.length === 0) {
    throw new Error(`No architectures reported for simulator ${simulatorUdid}`);
  }
  return archs;
}

async function installAppOnSimulator(appPath: string, simulatorUdid: string): Promise<void> {
  const simulator = new NativeSimctl();
  await simulator.installApp(simulatorUdid, appPath);
}

async function launchAppOnSimulator(bundleId: string, simulatorUdid: string, wdaPort: number): Promise<void> {
  const simulator = new NativeSimctl();
  await simulator.launchApp(simulatorUdid, bundleId, {environment: {USE_PORT: String(wdaPort)}});
}

async function terminateAppOnSimulator(bundleId: string, simulatorUdid: string): Promise<void> {
  try {
    const simulator = new NativeSimctl();
    await simulator.terminateApp(simulatorUdid, bundleId);
  } catch {
    // Nothing running to terminate — ignore.
  }
}

/** Loopback base URL a simulator's WDA is reachable at for a given local port. */
function wdaBaseUrl(port: number): string {
  return `http://127.0.0.1:${port}`;
}

/** Poll WDA's /status until it responds or the attempt budget is exhausted. */
async function waitForWdaReady(port: number): Promise<boolean> {
  const url = `${wdaBaseUrl(port)}/status`;
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const res = await fetch(url, {signal: AbortSignal.timeout(2000)});
      if (res.ok) {
        return true;
      }
    } catch {
      // Not up yet — retry.
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return false;
}

async function getAppBundleId(appPath: string): Promise<string> {
  const manifest = (await plist.parsePlistFile(path.join(appPath, 'Info.plist'))) as {CFBundleIdentifier?: string};
  if (!manifest.CFBundleIdentifier) {
    throw new Error(`No CFBundleIdentifier found in ${appPath}`);
  }
  return manifest.CFBundleIdentifier;
}

async function getWdaVersion(appPath: string): Promise<string | undefined> {
  const [manifestPath] = await fs.glob(WDA_LIB_MANIFEST, {cwd: appPath, absolute: true});
  if (!manifestPath) {
    return undefined;
  }
  const manifest = (await plist.parsePlistFile(manifestPath)) as {CFBundleShortVersionString?: string};
  return manifest.CFBundleShortVersionString;
}

/** Whether the simulator holds another WDA version than the given bundle. Both share one bundle ID. */
async function isInstalledWdaOutdated(simulatorUdid: string, bundleId: string, wdaAppPath: string): Promise<boolean> {
  const expected = await getWdaVersion(wdaAppPath).catch(() => undefined);
  if (!expected) {
    return false;
  }
  let installed: string | undefined;
  try {
    installed = await getWdaVersion(await new NativeSimctl().getAppContainer(simulatorUdid, bundleId, 'app'));
  } catch (error: any) {
    log.debug(`Cannot read the version of the installed WDA: ${error.message}`);
  }
  if (installed === expected) {
    return false;
  }
  log.info(`Installed WDA version is ${installed ?? 'unknown'}, expected ${expected}`);
  return true;
}

async function getWDAState(simulatorUdid: string, bundleId: string): Promise<WDAState> {
  const simulator = new NativeSimctl();
  const installed = await simulator.isAppInstalled(simulatorUdid, bundleId);
  if (!installed) {
    return {installed: false, running: false};
  }

  try {
    const processes = await simulator.listProcesses(simulatorUdid);
    return {installed: true, running: processes.some(({name}) => name === bundleId)};
  } catch {
    return {installed: true, running: false};
  }
}

// ── Main pipeline ──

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
    if (!(await fileExists(envAppPath))) {
      throw new Error(`APPIUM_MCP_WDA_APP_PATH points to a non-existent path: ${envAppPath}`);
    }
    if (forceRefreshWda) {
      log.warn('forceRefreshWda=true only reinstalls WDA because APPIUM_MCP_WDA_APP_PATH is set');
    }
    return {
      wdaAppPath: envAppPath,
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
  if (!forceRefreshWda && (await fileExists(wdaAppPath))) {
    return {wdaAppPath, version: wdaVersion, source: 'cache'};
  }

  await downloadWda(extractDir, platform, 'sim', archStr);
  return {wdaAppPath, version: wdaVersion, source: 'download'};
}

async function installWdaStep(
  result: PrepareResult,
  udid: string,
  wdaAppPath: string,
  forceReinstall: boolean,
): Promise<void> {
  try {
    const bundleId = await getAppBundleId(wdaAppPath);
    const wdaState = await getWDAState(udid, bundleId);

    // Keep the installed WDA only if it is the one the embedded driver expects.
    const shouldInstall =
      !wdaState.installed || forceReinstall || (await isInstalledWdaOutdated(udid, bundleId, wdaAppPath));

    // XCUITest won't reuse a WDA it didn't start (its connection factory needs
    // wdaLocalPort free), so the session connects to this instance via the
    // returned webDriverAgentUrl instead. Launch on a freshly allocated port so
    // each simulator gets its own — terminate any prior instance first so the
    // port we report is the one actually serving.
    if (wdaState.running) {
      log.info(`Terminating existing WDA (${bundleId}) before relaunch...`);
      await terminateAppOnSimulator(bundleId, udid);
    }

    if (shouldInstall) {
      log.info(`Installing WDA on simulator ${udid}...`);
      await installAppOnSimulator(wdaAppPath, udid);
    }

    const wdaPort = await findFreePort();
    let ready = false;
    try {
      log.info(`Launching WDA (${bundleId}) on port ${wdaPort}...`);
      await launchAppOnSimulator(bundleId, udid, wdaPort);
      ready = await waitForWdaReady(wdaPort);
    } finally {
      // Once WDA has bound the port the OS guards it; on failure it's free again.
      // Either way the reservation has served its purpose — release it.
      releaseReservedPort(wdaPort);
    }

    if (!ready) {
      result.wda_install = {
        status: 'failed',
        detail: `WDA launched on port ${wdaPort} but did not become ready`,
      };
      return;
    }

    const webDriverAgentUrl = wdaBaseUrl(wdaPort);
    result.wdaLocalPort = wdaPort;
    result.webDriverAgentUrl = webDriverAgentUrl;
    result.capabilitiesHint = {'appium:webDriverAgentUrl': webDriverAgentUrl};
    result.wda_install = {
      status: 'completed',
      detail: `WDA ${shouldInstall ? '' : 'already installed, '}launched and ready on ${webDriverAgentUrl}`,
    };
    result.ready = true;
  } catch (error: any) {
    result.wda_install = {status: 'failed', detail: error.message};
  }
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

  // ── Step 3: Install & launch WDA ──
  await installWdaStep(result, udid, wdaAppPath, forceRefreshWda);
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
    .describe('If true, only boot the simulator without downloading or installing WDA. Default: false.'),
  forceRefreshWda: z.boolean().optional().describe('If true, re-download and reinstall WDA. Default: false.'),
});

export default function prepareIosSimulator(server: FastMCP): void {
  server.addTool({
    name: 'prepare_ios_simulator',
    description:
      'Boot an iOS/tvOS simulator, download/cache WDA, and launch it on a free per-simulator port. ' +
      'Pass capabilitiesHint (appium:webDriverAgentUrl) to appium_session_management action=create to reuse WDA. ' +
      'skipWda=true only boots. APPIUM_MCP_WDA_APP_PATH can point to an extracted WebDriverAgentRunner-Runner.app (absolute path) to skip download.',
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
