import appiumConfig, {defineConfig, ignorePatterns} from '@appium/oxc-config/oxfmt';

export default defineConfig({
  ...appiumConfig,
  // MCP discovery captures use their exact SHA-256 digest as the filename.
  ignorePatterns: [
    ...ignorePatterns,
    'packages/documentation/',
    'packages/appium-mcp/docs/',
    'evals/mobile-workflows/results/five-providers/[0-9a-f][0-9a-f][0-9a-f][0-9a-f]*.json',
  ],
});
