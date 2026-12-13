import AgentCompactPlugin from './agent-compact.js';

/** Compact interactions with a smaller catalog for prepared native devices. */
export default class AgentFocusedPlugin extends AgentCompactPlugin {
  getToolAllowlist(): readonly RegExp[] {
    return [
      /^appium_agent_(snapshot|actions|scroll)$/,
      /^appium_(session_management|app_lifecycle|context|alert|mobile_keyboard|screenshot|get_page_source|find_element|gesture)$/,
    ];
  }
}
