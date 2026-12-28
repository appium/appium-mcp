/**
 * Tool to get page source from the Android session
 *
 * TOOL EXTENSION GUIDE:
 * This tool demonstrates the traditional approach where metadata is defined inline.
 *
 * ALTERNATIVE APPROACH: You can also use YAML metadata files for better separation.
 * See src/tools/metadata/ for examples and src/tools/scroll-with-yaml.example.ts
 *
 * For detailed documentation on adding tools, see docs/CONTRIBUTING.md
 */
import type {FastMCP} from 'fastmcp';
import {z} from 'zod';

import {adapterFor} from '../../drivers/adapter.js';
import type {DriverAdapter} from '../../drivers/types.js';
import {generateAllElementLocators} from '../../locators/generate-all-locators.js';
import {WEB_ELEMENT_TREE, webElementsToDOM} from '../../locators/source-parsing.js';
import type {DriverName} from '../../locators/types.js';
import {LOCATOR_GENERATOR_URI} from '../../resources/locator-generator.js';
import {clientSupportsMcpApps, isMcpAppsEnabled} from '../../ui/mcp-apps.js';
import {createUIResource, createLocatorGeneratorUI, addUIResourceToResponse} from '../../ui/mcp-ui-utils.js';
import {rethrowUnlessUnsupported} from '../../utils/webdriver-errors.js';
import {resolveDriver, textResult, errorResult, toolErrorMessage} from '../tool-response.js';

async function locatorSource(commands: DriverAdapter, isNative: boolean) {
  if (!isNative && commands.executeWebScript) {
    try {
      return webElementsToDOM(await commands.executeWebScript(WEB_ELEMENT_TREE));
    } catch (err) {
      rethrowUnlessUnsupported(err);
    }
  }
  return commands.getPageSource();
}

export default function generateLocators(server: FastMCP): void {
  const mcpAppsEnabled = isMcpAppsEnabled();
  server.addTool({
    name: 'generate_locators',
    description: `Generate current-page locator candidates for inspection. Defaults: controls for UiAutomator2/XCUITest/Web; all elements except hierarchy for other native drivers.`,
    _meta: mcpAppsEnabled ? {ui: {resourceUri: LOCATOR_GENERATOR_URI}} : undefined,
    parameters: z.object({
      query: z
        .string()
        .optional()
        .describe(
          'Case-insensitive literal substring of an element tag or attribute value (name, label, text, ID, etc.). Searches all element types, including hidden elements. Blank or omitted keeps the default driver-specific filter.',
        ),
      xpathAttributes: z
        .array(
          z
            .string()
            .trim()
            .regex(/^[A-Za-z_][A-Za-z0-9_.-]*$/),
        )
        .max(20)
        .optional()
        .describe(
          'Additional XPath attribute names in priority order, e.g. AutomationId or data-testid. Tried before built-in attributes; defaults remain as fallback. No namespace prefixes or XPath expressions.',
        ),
      sessionId: z.string().optional().describe('Session ID; defaults to the active session.'),
    }),
    annotations: {
      readOnlyHint: true,
      openWorldHint: false,
    },
    execute: async (
      args: {sessionId?: string; query?: string; xpathAttributes?: string[]},
      context: any,
    ): Promise<any> => {
      const {log} = context;
      log.info('Getting page source');
      const resolved = await resolveDriver(args.sessionId);
      if (!resolved.ok) {
        return resolved.result;
      }
      const {driver} = resolved;
      const commands = adapterFor(driver);

      try {
        const capabilities = commands.getCapabilities();
        const driverName = String(
          capabilities['appium:automationName'] ?? capabilities.automationName ?? '',
        ).toLowerCase() as DriverName;
        // Read the driver's current context: a cached NATIVE_APP value can be stale
        // after attaching to a session that already has an active WebView.
        const isNative = ['uiautomator2', 'xcuitest', 'espresso'].includes(driverName)
          ? (await commands.getCurrentContext()) === 'NATIVE_APP'
          : !capabilities.browserName;

        const pageSource = await locatorSource(commands, isNative);
        if (!pageSource) {
          return errorResult('Page source is empty or null.');
        }

        const query = args.query?.trim();
        const elementsWithLocators = generateAllElementLocators(pageSource, isNative, driverName, {
          ...(query ? {query, fetchableOnly: false} : {fetchableOnly: true}),
          ...(args.xpathAttributes?.length ? {xpathAttributes: [...new Set(args.xpathAttributes)]} : {}),
        });

        const textResponse = textResult(
          JSON.stringify({
            interactableElements: elementsWithLocators,
            message: 'Page source retrieved successfully',
            instruction: `These are the locators for the current page. Use this to generate code for the current page.
                     Using the template provided by generate://code-with-locators resource.`,
          }),
        );

        // The static MCP App reads the existing JSON text result instead of
        // receiving a second copy rendered into inline HTML.
        if (mcpAppsEnabled && clientSupportsMcpApps(server, context)) {
          return textResponse;
        }

        return addUIResourceToResponse(textResponse, () =>
          createUIResource(
            `ui://appium-mcp/locator-generator/${Date.now()}`,
            createLocatorGeneratorUI(elementsWithLocators),
          ),
        );
      } catch (err: unknown) {
        log.error('Error getting page source:', err);
        return errorResult(`Failed to get page source: ${toolErrorMessage(err)}`);
      }
    },
  });
}
