import type {ContentResult, FastMCP} from 'fastmcp';
import {z} from 'zod';

import {adapterFor} from '../../drivers/adapter.js';
import {getSessionId, setCurrentContext} from '../../session-store.js';
import {createUIResource, createContextSwitcherUI, addUIResourceToResponse} from '../../ui/mcp-ui-utils.js';
import {stringifyToolJson} from '../../utils/secret-masking.js';
import {resolveDriver, textResult, errorResult, toolErrorMessage} from '../tool-response.js';

const contextSchema = z.object({
  action: z.enum(['list', 'switch']).describe('Use list to fetch contexts or switch to change context.'),
  context: z
    .string()
    .optional()
    .describe('Required when action is switch. Common values: NATIVE_APP or WEBVIEW_<id>/WEBVIEW_<package>.'),
  sessionId: z.string().optional().describe('Session ID; defaults to the active session.'),
});

export default function context(server: FastMCP): void {
  server.addTool({
    name: 'appium_context',
    description:
      'Manage Appium contexts with one tool. action=list returns all contexts and current context. action=switch changes to a target context.',
    parameters: contextSchema,
    annotations: {
      readOnlyHint: false,
      openWorldHint: false,
    },
    execute: async (
      args: z.infer<typeof contextSchema>,
      _context: Record<string, unknown> | undefined,
    ): Promise<ContentResult> => {
      const sessionId = args.sessionId ?? getSessionId() ?? undefined;
      const resolved = await resolveDriver(sessionId);
      if (!resolved.ok) {
        return resolved.result;
      }
      const {driver} = resolved;
      const commands = adapterFor(driver);

      try {
        const [currentContext, availableContexts] = await Promise.all([
          commands.getCurrentContext(),
          commands.getContexts(),
        ]);

        if (currentContext) {
          setCurrentContext(currentContext, sessionId, driver);
        }

        if (args.action === 'list') {
          if (!availableContexts || availableContexts.length === 0) {
            return textResult('No contexts available.');
          }

          const textResponse = textResult(
            `Available contexts: ${stringifyToolJson(availableContexts, 2)}\nCurrent context: ${currentContext}`,
          );

          return addUIResourceToResponse(textResponse, () =>
            createUIResource(
              `ui://appium-mcp/context-switcher/${Date.now()}`,
              createContextSwitcherUI(availableContexts, currentContext),
            ),
          );
        }

        if (!args.context) {
          return errorResult('context is required when action is switch');
        }

        if (currentContext === args.context) {
          return textResult(`Already on context "${args.context}".`);
        }

        if (!availableContexts || availableContexts.length === 0) {
          return errorResult('No contexts available. Cannot switch context.');
        }

        if (!availableContexts.includes(args.context)) {
          return errorResult(
            `Context "${args.context}" not found. Available contexts: ${stringifyToolJson(availableContexts, 2)}`,
          );
        }

        await commands.setContext(args.context);
        const newContext = await commands.getCurrentContext();
        setCurrentContext(newContext, sessionId, driver);

        return textResult(`Successfully switched context from "${currentContext}" to "${newContext}".`);
      } catch (err: unknown) {
        return errorResult(`Failed context action ${args.action}. err: ${toolErrorMessage(err)}`);
      }
    },
  });
}
