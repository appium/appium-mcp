import type {ADB} from 'appium-adb';

import {log} from '../logger.js';
/**
 * Singleton ADB Manager to prevent multiple ADB instances
 * This ensures only one ADB instance per host machine
 */
export class ADBManager {
  private static instance: ADBManager;
  private adbInstance: ADB | null = null;
  private isInitialized = false;
  private initializationPromise: Promise<ADB> | null = null;

  private constructor() {}

  /**
   * Get the singleton instance of ADBManager
   */
  public static getInstance(): ADBManager {
    if (!ADBManager.instance) {
      ADBManager.instance = new ADBManager();
    }
    return ADBManager.instance;
  }

  /**
   * Initialize ADB instance with configuration
   * @param options ADB configuration options
   * @returns Promise<ADB> The initialized ADB instance
   */
  public async initialize(options: {adbExecTimeout?: number; udid?: string} = {}): Promise<ADB> {
    // If already initialized, return existing instance
    if (this.isInitialized && this.adbInstance) {
      log.debug('ADB instance already initialized, returning existing instance');
      return this.adbInstance;
    }

    // If initialization is in progress, wait for it
    if (this.initializationPromise) {
      log.debug('ADB initialization in progress, waiting for completion');
      return await this.initializationPromise;
    }

    // Start initialization
    this.initializationPromise = this._createADBInstance(options);

    try {
      this.adbInstance = await this.initializationPromise;
      this.isInitialized = true;
      log.info('ADB instance initialized successfully');
      return this.adbInstance;
    } catch (error) {
      log.error(`Failed to initialize ADB instance: ${String(error)}`);
      this.initializationPromise = null;
      throw error;
    }
  }

  /**
   * Create ADB instance with proper error handling
   * @param options ADB configuration options
   * @returns Promise<ADB> The created ADB instance
   */
  private async _createADBInstance(options: {adbExecTimeout?: number; udid?: string} = {}): Promise<ADB> {
    const defaultOptions = {
      adbExecTimeout: 60000,
      ...options,
    };

    log.info(`Creating ADB instance with options: ${JSON.stringify(defaultOptions)}`);

    try {
      const {ADB} = await import('appium-adb');
      const adb = await ADB.createADB(defaultOptions);
      log.info('ADB instance created successfully');
      return adb;
    } catch (error) {
      log.error(`Failed to create ADB instance: ${String(error)}`);
      throw new Error(`ADB initialization failed: ${String(error)}`, {cause: error});
    }
  }
}
