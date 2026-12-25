import type {AppiumMcpCore, McpRegistry} from '../plugin.js';
import {readBooleanEnv} from '../utils/env.js';
import {compactRefActions} from './agent-action.js';
import AgentActionsPlugin from './agent-actions.js';

/** Compact observations and a single ref-action tool, including long press. */
export default class AgentCompactPlugin extends AgentActionsPlugin {
  protected override readonly adaptive = true;
  protected override readonly refLongPressMs = readBooleanEnv('APPIUM_MCP_EXPERIMENTAL_SHORT_HOLD', false)
    ? 800
    : undefined;
  protected override readonly actionResultGuidance =
    'Check rows, updates and new text for the outcome. The completed count confirms steps only. Report unverified saves as attempts. Inspect after failure.';

  getInteractionInstructions() {
    return '- Prefer snapshots and ref actions for native UI and desktop browsers. Desktop refs support tap only. Use standard tools otherwise.';
  }

  override register(registry: McpRegistry, core: AppiumMcpCore) {
    this.registerSnapshot(registry, core);
    this.registerActions(registry, core, compactRefActions);
  }
}
