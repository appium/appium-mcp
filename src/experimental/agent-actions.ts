import {z} from 'zod';

import type {AppiumMcpCore, McpRegistry} from '../plugin.js';
import {step, snapshotScope} from './agent-action.js';
import AgentBatchPlugin from './agent-batch.js';

const parameters = z.object({
  ...snapshotScope,
  steps: z.array(step).min(1).max(8),
});

export default class AgentActionsPlugin extends AgentBatchPlugin {
  protected readonly actionResultGuidance: string = 'Returns observation and completed count. Inspect after failure.';

  override register(registry: McpRegistry, core: AppiumMcpCore) {
    super.register(registry, core);
    this.registerActions(registry, core);
  }

  protected registerActions(registry: McpRegistry, core: AppiumMcpCore) {
    const scrollArgs = z.object({
      ...snapshotScope,
      direction: z.enum(['up', 'down']),
      untilLabel: z.string().min(1).optional().describe('Exact compact row label to reveal.'),
    });
    registry.addTool({
      name: 'appium_agent_scroll',
      description:
        'Scroll once or until an exact label appears (up to four scrolls). Use returned refs for the next action.',
      parameters: scrollArgs,
      annotations: {readOnlyHint: false, idempotentHint: false},
      execute: async (args) => {
        const {sessionId, snapshot, ...scroll} = scrollArgs.parse(args);
        return this.observe(core, sessionId, snapshot, [], undefined, scroll);
      },
    });
    registry.addTool({
      name: 'appium_agent_actions',
      description: `Apply 1–8 ordered tap, double_tap, clear or type steps using refs from the latest snapshot. ${this.actionResultGuidance}`,
      parameters,
      annotations: {readOnlyHint: false, idempotentHint: false},
      execute: async (args) => {
        const {sessionId, snapshot, steps} = parameters.parse(args);
        return this.observe(core, sessionId, snapshot, steps, 'actions');
      },
    });
  }
}
