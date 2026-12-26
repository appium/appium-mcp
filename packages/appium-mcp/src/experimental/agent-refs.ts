import {refsWithSessionTools} from './agent-tools.js';
import {AgentUiPlugin} from './agent-ui.js';

/** Standalone Refs adds session management to the host-managed refs catalog. */
export default class AgentRefsPlugin extends AgentUiPlugin {
  getToolAllowlist(): readonly RegExp[] {
    return refsWithSessionTools;
  }

  override getInteractionInstructions() {
    return [
      '- Refs: use appium_session_management to create with explicit capabilities on a prepared device or attach with a supplied server URL and session ID.',
      '- Use only appium_agent_snapshot, appium_agent_actions and appium_agent_scroll for UI interactions. Take a fresh snapshot after switching sessions.',
      '- When finished, detach from borrowed sessions and delete only sessions you created for this task.',
    ].join('\n');
  }
}
