import {AgentCatalogPlugin} from './agent-catalog.js';
import {focusedTools} from './agent-tools.js';

/** Start with Refs and expand to Focused for the lifetime of the server. */
export default class AgentAutoPlugin extends AgentCatalogPlugin {
  constructor() {
    super('auto');
  }

  getToolAllowlist(): readonly RegExp[] {
    return focusedTools;
  }

  override getInteractionInstructions() {
    return [
      '- Start with appium_agent_snapshot, appium_agent_actions and appium_agent_scroll for UI interactions.',
      '- If navigation stalls, check the updated tool list for Focused tools. The server never retries an action.',
      '- Detach from borrowed sessions and delete only sessions you created for this task.',
    ].join('\n');
  }
}
