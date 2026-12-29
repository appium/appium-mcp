// Keep this entry point independent of the server and its driver dependencies.
const refs = /^appium_agent_(snapshot|actions|scroll|tap_sequence)$/;

// CLI Refs, host refs and the initial Auto selection share this allowlist.
export const refsWithSessionTools: readonly RegExp[] = [refs, /^appium_session_management$/];
export const focusedTools: readonly RegExp[] = [
  ...refsWithSessionTools,
  /^appium_(alert|mobile_keyboard|mobile_press_key|screenshot)$/,
  /^appium_(app_lifecycle|context|get_page_source|find_element|gesture|perform_actions)$/,
];
export const focusedToolsWithTyping: readonly RegExp[] = [...focusedTools, /^appium_agent_type$/];

export type AgentMode = 'off' | 'refs' | 'focused';

/** Choose which discovered tools to offer the model for one turn. Server policy still applies. */
export function selectAgentTools<T extends {name: string}>(tools: readonly T[], mode: AgentMode): T[] {
  if (mode === 'off') {
    return tools.filter(({name}) => !name.startsWith('appium_agent_'));
  }
  if (mode !== 'refs' && mode !== 'focused') {
    throw new TypeError('Unknown agent mode');
  }
  const rules = mode === 'refs' ? refsWithSessionTools : focusedToolsWithTyping;
  return tools.filter(({name}) => rules.some((rule) => rule.test(name)));
}
