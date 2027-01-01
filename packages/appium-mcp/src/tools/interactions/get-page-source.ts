import type {ContentResult, FastMCP} from 'fastmcp';
import {z} from 'zod';

import {adapterFor} from '../../drivers/adapter.js';
import type {DriverAdapter} from '../../drivers/types.js';
import {webElementsToDOM, webPageSourceScript} from '../../locators/source-parsing.js';
import {PAGE_SOURCE_INSPECTOR_URI} from '../../resources/page-source-inspector.js';
import {clientSupportsMcpApps, isMcpAppsEnabled} from '../../ui/mcp-apps.js';
import {createUIResource, createPageSourceInspectorUI, addUIResourceToResponse} from '../../ui/mcp-ui-utils.js';
import {maskSecrets, stringifyToolJson} from '../../utils/secret-masking.js';
import {maskJson} from '../../utils/sensitive.js';
import {rethrowUnlessUnsupported} from '../../utils/webdriver-errors.js';
import {sourceContext} from '../source-context.js';
import {resolveDriver, textResult, errorResult, toolErrorMessage} from '../tool-response.js';
import {savePageSourceToFile} from './page-source-file.js';
import {simpleWebTag} from './page-source-summary.js';

async function filteredWebSource(commands: DriverAdapter, selector?: string) {
  let result: unknown;
  try {
    if (!commands.executeWebScript || (await sourceContext(commands)).isNative) {
      return;
    }
    result = maskJson(
      await commands.executeWebScript(webPageSourceScript(simpleWebTag(selector) === undefined)),
      maskSecrets,
    );
  } catch (err) {
    rethrowUnlessUnsupported(err);
    return;
  }
  if (!Array.isArray(result) || typeof result[0] !== 'string' || result.length !== 3) {
    throw new Error('Invalid web page source');
  }
  return {html: result[0], document: webElementsToDOM(result[1], result[2])};
}

export default function getPageSource(server: FastMCP): void {
  const mcpAppsEnabled = isMcpAppsEnabled();
  const pageSourceSchema = z.object({
    saveToFile: z.boolean().default(false).describe('Save fresh source to a file and return path/bytes.'),
    selector: z.string().optional().describe('XPath 3.1 selecting elements in native XML or the live web DOM.'),
    pattern: z.string().min(1).optional().describe('Literal tag/attribute substring.'),
    sessionId: z.string().optional().describe('Session ID; defaults to the active session.'),
  });
  server.addTool({
    name: 'appium_get_page_source',
    description:
      'Get current page source. saveToFile=true returns server-local path/bytes and enables selector/pattern summaries.',
    _meta: mcpAppsEnabled ? {ui: {resourceUri: PAGE_SOURCE_INSPECTOR_URI}} : undefined,
    parameters: pageSourceSchema,
    annotations: {
      readOnlyHint: false,
      openWorldHint: false,
    },
    execute: async (
      args: z.infer<typeof pageSourceSchema>,
      context: Record<string, unknown> | undefined,
    ): Promise<ContentResult> => {
      const resolved = await resolveDriver(args.sessionId);
      if (!resolved.ok) {
        return resolved.result;
      }
      const {driver} = resolved;

      try {
        const filtered = args.selector !== undefined || args.pattern !== undefined;
        if (filtered && !args.saveToFile) {
          return errorResult('Use saveToFile=true when selecting or filtering page source nodes.');
        }
        const commands = adapterFor(driver);
        const web = filtered ? await filteredWebSource(commands, args.selector) : undefined;
        const rawSource = web?.html ?? (await commands.getPageSource());
        if (!rawSource) {
          return errorResult('Page source is empty or null');
        }
        // Mask before saving the file or escaping the source again for the inspector.
        const pageSource = maskSecrets(rawSource);

        if (args.saveToFile === true) {
          return textResult(stringifyToolJson(await savePageSourceToFile(pageSource, args, web?.document)));
        }

        const textResponse = textResult('Page source retrieved successfully: \n' + '```xml ' + pageSource + '```');

        // MCP Apps-capable clients fetch the static inspector once and pass
        // this existing text result to it, avoiding a second copy of the XML.
        if (mcpAppsEnabled && clientSupportsMcpApps(server, context)) {
          return textResponse;
        }

        // Add interactive page source inspector UI
        return addUIResourceToResponse(textResponse, () =>
          createUIResource(`${PAGE_SOURCE_INSPECTOR_URI}/${Date.now()}`, createPageSourceInspectorUI(pageSource)),
        );
      } catch (err: unknown) {
        return errorResult(`Failed to get page source. Error: ${toolErrorMessage(err)}`);
      }
    },
  });
}
