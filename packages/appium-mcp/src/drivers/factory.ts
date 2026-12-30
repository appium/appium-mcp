import type {Capabilities} from '../session/types.js';
import {createEmbeddedSession} from './embedded/create-session.js';
import {createRemoteSession} from './remote/create-session.js';
export {startChromium} from './embedded/chromium.js';

export type DriverOptions =
  | {mode: 'embedded'; platform: 'android' | 'ios'; capabilities: Capabilities}
  | {mode: 'remote'; remoteServerUrl: string; capabilities: Capabilities};

export function createDriver(options: DriverOptions) {
  return options.mode === 'embedded'
    ? createEmbeddedSession(options.platform, options.capabilities)
    : createRemoteSession(options.remoteServerUrl, options.capabilities);
}
