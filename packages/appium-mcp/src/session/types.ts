import type {DriverInstance} from '../drivers/types.js';

export type {DriverInstance};

export type {NullableDriverInstance} from '../drivers/types.js';

export interface Capabilities {
  platformName: string;
  'appium:automationName': string;
  'appium:deviceName'?: string;
  [key: string]: any;
}

export type SessionCapabilities = Record<string, any>;

export type SessionOwnership = 'owned' | 'attached';

export interface SessionInfo {
  driver: DriverInstance;
  sessionId: string;
  currentContext: string | null;
  isDeletingSession: boolean;
  ownership: SessionOwnership;
  metadata: SessionMetadata;
  remoteServerUrl?: string;
}

export interface SessionMetadata {
  platform: string | null;
  automationName: string | null;
  deviceName: string | null;
  capabilities: SessionCapabilities;
}
