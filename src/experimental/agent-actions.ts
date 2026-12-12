import {z} from 'zod';

import type {AppiumMcpCore, McpRegistry} from '../plugin.js';
import AgentBatchPlugin from './agent-batch.js';

const ref = z.number().int().nonnegative();
const step = z.discriminatedUnion('action', [
  z.strictObject({action: z.literal('tap'), ref}),
  z.strictObject({action: z.literal('type'), ref, text: z.string().min(1)}),
  z.strictObject({action: z.literal('clear'), ref}),
]);
const parameters = z.object({
  sessionId: z.string().optional(),
  snapshot: z.string(),
  steps: z.array(step).min(1).max(8),
});

export default class AgentActionsPlugin extends AgentBatchPlugin {
  override register(registry: McpRegistry, core: AppiumMcpCore) {
    super.register(registry, core);
    const scrollArgs = z.object({
      snapshot: z.string(),
      sessionId: z.string().optional(),
      direction: z.enum(['up', 'down']),
      untilLabel: z.string().min(1).optional().describe('Exact compact row label to reveal.'),
    });
    registry.addTool({
      name: 'appium_agent_scroll',
      description:
        'Scroll the native viewport and return updated control refs in a diff. With untilLabel, stop when that exact label appears or after four scrolls; inspect the returned rows before tapping. Without a label scroll once.',
      parameters: scrollArgs,
      annotations: {readOnlyHint: false, idempotentHint: false},
      execute: async (args) => {
        const {sessionId, snapshot, ...scroll} = scrollArgs.parse(args);
        return this.observe(core, sessionId, snapshot, [], undefined, scroll);
      },
    });
    registry.addTool({
      name: 'appium_agent_actions',
      description:
        'Run 1–8 ordered tap, type or clear steps on refs from one native snapshot. Type sends text directly to a field. Clear empties it. Returns a final diff and confirmed step count. Inspect before retrying after failure.',
      parameters,
      annotations: {readOnlyHint: false, idempotentHint: false},
      execute: async (args) => {
        const {sessionId, snapshot, steps} = parameters.parse(args);
        return this.observe(core, sessionId, snapshot, steps, 'actions');
      },
    });
  }
}
