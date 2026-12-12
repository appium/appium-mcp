import type {AppiumMcpCore, McpRegistry} from '../plugin.js';
import AgentActionsPlugin from './agent-actions.js';

/** Same generation store and actions; one ref-action schema replaces the two tap aliases. */
export default class AgentCompactPlugin extends AgentActionsPlugin {
  protected override readonly adaptive = true;

  override register(registry: McpRegistry, core: AppiumMcpCore) {
    this.registerSnapshot(registry, core);
    this.registerActions(registry, core);
  }
}
