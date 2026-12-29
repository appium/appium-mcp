import {refsWithSessionTools} from './agent-tools.js';
import {AgentUiPlugin} from './agent-ui.js';

/** Expose the same five Refs tools at CLI startup and in host mode. */
export default class AgentRefsPlugin extends AgentUiPlugin {
  getToolAllowlist(): readonly RegExp[] {
    return refsWithSessionTools;
  }

  override getInteractionInstructions() {
    return [
      '- Refs: use appium_session_management to create with explicit capabilities on a prepared device or attach with a supplied server URL and session ID.',
      '- For a known native UiAutomator2 path with appPackage use appium_agent_tap_sequence. Otherwise use snapshot, actions and scroll. Refresh after switching sessions.',
      '- When finished, detach from borrowed sessions and delete only sessions you created for this task.',
    ].join('\n');
  }
}
