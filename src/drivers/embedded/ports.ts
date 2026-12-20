import log from '../../logger.js';
import type {Capabilities} from '../../session/capabilities.js';
import {findFreePort, releaseReservedPorts} from '../../utils/ports.js';

/**
 * Driver port capabilities to auto-allocate per platform for embedded sessions.
 *
 * Each embedded Appium driver defaults these to a fixed port (Android
 * `systemPort` 8200 / `mjpegServerPort` 7810, iOS `wdaLocalPort` 8100), so two
 * sessions created in the same process collide unless they get distinct ports.
 * Remote callers can't pick free ports on the host, so we must do it server-side
 * where the drivers actually run.
 */
const EMBEDDED_PORT_CAPABILITIES: Record<'android' | 'ios', string[]> = {
  android: ['appium:systemPort', 'appium:mjpegServerPort'],
  ios: ['appium:wdaLocalPort', 'appium:mjpegServerPort'],
};

/**
 * Auto-allocate driver ports for an embedded (local) session.
 *
 * Purely additive: only fills a port capability the caller (config or custom
 * caps) hasn't already set, so any explicitly provided value is preserved. This
 * keeps concurrent embedded sessions from binding the drivers' shared default
 * ports. No-op for remote sessions, where ports belong to the remote host.
 *
 * Returns the capabilities plus the list of ports this call reserved, so the
 * caller can release them via {@link releaseReservedPorts} once session creation
 * settles (the reservation only needs to guard the creation window). Caller-set
 * ports are not in `allocatedPorts` — they were never reserved by us.
 */
export async function assignEmbeddedDriverPorts(
  platform: 'android' | 'ios',
  capabilities: Capabilities,
): Promise<{capabilities: Capabilities; allocatedPorts: number[]}> {
  const result = {...capabilities};
  const allocatedPorts: number[] = [];

  // When the session points at an externally-managed WDA (e.g. a simulator's
  // WDA already launched by prepare_ios_simulator), that WDA owns its ports.
  // wdaLocalPort/mjpegServerPort would be ignored, so don't reserve them.
  if (platform === 'ios' && result['appium:webDriverAgentUrl']) {
    return {capabilities: result, allocatedPorts};
  }

  try {
    for (const cap of EMBEDDED_PORT_CAPABILITIES[platform]) {
      if (result[cap] == null || result[cap] === '') {
        const port = await findFreePort();
        result[cap] = port;
        allocatedPorts.push(port);
        log.debug(`Auto-allocated ${cap}=${port} for embedded ${platform} session`);
      }
    }

    return {capabilities: result, allocatedPorts};
  } catch (err) {
    // If we reserved any ports before failing, release them to avoid leaking.
    releaseReservedPorts(allocatedPorts);
    throw err;
  }
}
