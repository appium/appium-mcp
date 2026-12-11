import {z} from 'zod';

import type {AppiumMcpCore, McpRegistry} from '../plugin.js';
import AgentUiPlugin from './agent-ui.js';

const batchArgs = z.object({
  sessionId: z.string().optional(),
  snapshot: z.string(),
  refs: z.array(z.number().int().nonnegative()).min(1).max(8).describe('Ordered taps from the same snapshot.'),
});

// An alternative entry point for the same plugin. All three tools share one
// generation store and one per-session lock.
export default class AgentBatchPlugin extends AgentUiPlugin {
  override register(registry: McpRegistry, core: AppiumMcpCore) {
    super.register(registry, core);
    registry.addTool({
      name: 'appium_agent_batch_tap',
      description:
        'Tap 1–8 refs from the latest native snapshot in order, then return one diff. Stops at the first failure. Inspect the UI before retrying a partial batch.',
      parameters: batchArgs,
      annotations: {readOnlyHint: false, idempotentHint: false},
      execute: async (args) => {
        const {sessionId, snapshot, refs} = batchArgs.parse(args);
        return this.observe(
          core,
          sessionId,
          snapshot,
          refs.map((ref) => ({action: 'tap', ref})),
          'taps',
        );
      },
    });
  }
}
