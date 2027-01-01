import type {ActionSequence, Element as AppiumElement, Rect, StringRecord} from '@appium/types';
import type {ChromiumDriver} from 'appium-chromium-driver';
import type {AndroidUiautomator2Driver} from 'appium-uiautomator2-driver';
import type {XCUITestDriver} from 'appium-xcuitest-driver';
import type {Client} from 'webdriver';

export type EmbeddedDriver = AndroidUiautomator2Driver | XCUITestDriver;

export type DriverInstance = Client | EmbeddedDriver | ChromiumDriver;

export type NullableDriverInstance = DriverInstance | null;

export type DriverKind = 'uiautomator2' | 'xcuitest' | 'remote' | 'chromium';

/**
 * iOS-specific options for startRecordingScreen.
 * @see https://github.com/appium/appium-xcuitest-driver/blob/5bdad71/lib/commands/types.ts
 */
export interface IOSRecordingOptions {
  /** Video codec. Run `ffmpeg -codecs` for options. Default: mjpeg. */
  videoType?: string;
  /** Quality preset. Default: medium. */
  videoQuality?: 'low' | 'medium' | 'high' | 'photo' | number;
  /** Frames per second. Default: 10. */
  videoFps?: number;
  /** Width:height, each 1–16384; one dimension may be -1 or -2 to preserve the aspect ratio. */
  videoScale?: string;
  /** Output pixel format. Run `ffmpeg -pix_fmts` for options. Use yuv420p with videoType=libx264 for QuickTime compatibility. */
  pixelFormat?: string;
  /** Maximum duration in seconds. Default: 180, max: 4200. */
  timeLimit?: number;
  /** If true, discard any active recording and start fresh. Default: false. */
  forceRestart?: boolean;
  /** FFMPEG hardware acceleration backend. */
  hardwareAcceleration?: 'videoToolbox' | 'cuda' | 'amf_dx11' | 'qsv' | 'vaapi';
}

/**
 * Android-specific options for startRecordingScreen.
 * @see https://github.com/appium/appium-xcuitest-driver/blob/5bdad71/lib/commands/types.ts
 */
export interface AndroidRecordingOptions {
  /** Frame size in WIDTHxHEIGHT format (e.g. 1280x720). Defaults to native display resolution. */
  videoSize?: string;
  /** Maximum duration in seconds. Default: 180, max: 1800. Values >180 require ffmpeg for chunk merging. */
  timeLimit?: number;
  /** Video bit rate in bits per second. Default: 4000000. */
  bitRate?: number;
  /** Show timestamp overlay. Requires API level 27+. */
  bugReport?: boolean;
  /** If true, discard any active recording and start fresh. Default: false. */
  forceRestart?: boolean;
}

export interface InstalledApp {
  packageName: string;
  appName: string;
}

export interface DeviceCommands {
  getCapabilities(): {automationName?: string; 'appium:automationName'?: string; browserName?: string};
  isSimulator(): boolean | Promise<boolean>;
  isAppInstalled(id: string): Promise<boolean>;
  /** A simulator lists all its apps if `type` is omitted. Android ignores it. */
  listApps(type?: 'User' | 'System'): Promise<InstalledApp[]>;
  deepLink(url: string, appId?: string, waitForLaunch?: boolean): Promise<void>;
  pressKey?(keycode: number, longPress: boolean): Promise<void>;
  pressButton?(name: string): Promise<void>;
  shake?(): Promise<void>;
  openNotifications?(): Promise<void>;
}

export interface CommonCommands {
  installApp(path: string): Promise<void>;
  execute(cmd: string, params: any): Promise<any>;
  queryAppState(appId: string): Promise<number>;
  getSessionDriverSettings(): Promise<StringRecord<unknown>>;
  activateApp(appId: string): Promise<void>;
  getCurrentContext(): Promise<string>;
  getContexts(): Promise<string[]>;
  /** A remote client hides sensitive text in its own logs and asks the server to do the same. */
  setValue(elementUUID: string, text: string, sensitive?: boolean): Promise<unknown>;
  clearElement(elementId: string): Promise<void>;
  elementClick(elementUUID: string): Promise<void>;
  findElement(strategy: string, selector: string): Promise<unknown>;
  findElements(strategy: string, selector: string): Promise<unknown>;
  getElementRect(elementUUID: string): Promise<Rect>;
  getWindowRect(): Promise<Rect>;
  performActions(operation: StringRecord<any>[] | ActionSequence[]): Promise<void>;
  getPageSource(): Promise<string>;
  getScreenshot(elementId?: string): Promise<string>;
  getElementText(elementUUID: string): Promise<string>;
  getElementAttribute(elementUUID: string, attribute: string): Promise<string | null>;
  getActiveElement(): Promise<AppiumElement>;
  getAlertText(): Promise<string | null>;
  back(): Promise<void>;
}

export interface DriverAdapter extends CommonCommands, DeviceCommands {
  readonly kind: DriverKind;
  executeWebScript?(script: string): Promise<unknown>;
  getWindowHandle?(): Promise<string>;
  getChromeCapabilities?(): Promise<unknown>;
  navigateBrowser?(url: string): Promise<unknown>;
  getChromeWindowHandle?(): Promise<string>;
  getAppiumExtensions?(): Promise<unknown>;
  updateSessionDriverSettings(settings: StringRecord<unknown>): Promise<void>;
  setContext(name?: string): Promise<void>;
  getOrientation(): Promise<'LANDSCAPE' | 'PORTRAIT'>;
  setOrientation(orientation: 'LANDSCAPE' | 'PORTRAIT'): Promise<void>;
  startRecordingScreen(options?: IOSRecordingOptions | AndroidRecordingOptions): Promise<string>;
  stopRecordingScreen(): Promise<string>;
}
