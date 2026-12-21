import crypto from 'node:crypto';

import {transformSync} from 'oxc-transform';

const TRANSFORM_CACHE_VERSION = 'appium-mcp-oxc-transform-esm-v1';

const config = {
  testEnvironment: 'node',
  // Restrict Jest to the source tree to avoid discovering compiled tests under dist/
  roots: ['<rootDir>/src'],
  testMatch: ['**/?(*.)+(spec|test).[tj]s?(x)'],
  extensionsToTreatAsEsm: ['.ts'],
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
    // Mock @appium/support to avoid ESM/CommonJS issues with uuid
    '^@appium/support$': '<rootDir>/src/tests/__mocks__/@appium/support.ts',
  },
  modulePathIgnorePatterns: [
    '<rootDir>/src/resources/submodules/', // Ignores everything in submodules
  ],
  // Ignore compiled files under dist to prevent duplicate test discovery
  testPathIgnorePatterns: ['/dist/', '/node_modules/', '/src/resources/submodules'],
  transform: {
    '^.+\\.tsx?$': ['<rootDir>/jest.config.js'],
  },
  // Add this to ensure Jest can handle ESM
  // Exclude ES modules from transformation
  transformIgnorePatterns: ['node_modules/(?!(@xmldom|fast-xml-parser|xpath|uuid)/)'],
};

Object.defineProperty(config, 'process', {
  enumerable: false,
  value(sourceText, sourcePath) {
    const {code, map, errors} = transformSync(sourcePath, sourceText, {target: 'es2022', sourcemap: true});
    if (errors.length) {
      throw new Error(errors.map((error) => error.message).join('\n'));
    }
    return {code, map};
  },
});

Object.defineProperty(config, 'getCacheKey', {
  enumerable: false,
  value(sourceText, sourcePath, transformOptions) {
    return crypto
      .createHash('sha256')
      .update(TRANSFORM_CACHE_VERSION)
      .update('\0')
      .update(sourcePath)
      .update('\0')
      .update(sourceText)
      .update('\0')
      .update(transformOptions.configString)
      .digest('hex');
  },
});

export default config;
