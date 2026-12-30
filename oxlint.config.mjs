import appiumConfig, {defineConfig, ignorePatterns} from '@appium/oxc-config/oxlint';

const useServerLogger = 'Use log from packages/appium-mcp/src/logger.ts so tool text masking and stdio routing apply.';

export default defineConfig({
  extends: [appiumConfig],
  ignorePatterns: [...ignorePatterns, 'packages/documentation/'],
  rules: {
    'no-console': 'off',
  },
  overrides: [
    {
      files: ['packages/appium-mcp/src/**'],
      excludeFiles: ['packages/appium-mcp/src/tests/**', 'packages/appium-mcp/src/logger.ts'],
      rules: {
        // Also catch destructuring and globalThis.console.
        'no-restricted-globals': [
          'error',
          {globals: [{name: 'console', message: useServerLogger}], checkGlobalObject: true, globalObjects: ['global']},
        ],
        'no-restricted-imports': [
          'error',
          {
            paths: [
              {name: '@appium/support', importNames: ['logger', 'console', 'default'], message: useServerLogger},
              ...['@appium/logger', '@wdio/logger', 'node:console', 'console'].map((name) => ({
                name,
                message: useServerLogger,
              })),
              ...['node:process', 'process'].map((name) => ({
                name,
                importNames: ['stdout', 'stderr', 'default'],
                message: useServerLogger,
              })),
            ],
          },
        ],
        'no-restricted-properties': [
          'error',
          {object: 'process', property: 'stdout', message: useServerLogger},
          {object: 'process', property: 'stderr', message: useServerLogger},
          {object: 'log', property: 'unwrap', message: useServerLogger},
          {object: 'logger', property: 'unwrap', message: useServerLogger},
        ],
      },
    },
  ],
});
