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
    'Read the returned UI: rows or updates show controls; optional text lists newly visible labels. Finish when the observation shows the requested outcome. Empty rows mean no listed controls. completed counts steps. Inspect after failure.';

  getInteractionInstructions() {
    return '- For native UI, prefer the registered compact snapshot, ref actions and scroll tools for supported interactions. Use standard tools for other operations.';
  }

  override register(registry: McpRegistry, core: AppiumMcpCore) {
    this.registerSnapshot(registry, core);
    this.registerActions(registry, core, compactRefActions);
  }
}
