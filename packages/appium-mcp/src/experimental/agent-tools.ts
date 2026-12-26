// Keep this entry point independent of the server and its driver dependencies.
const refs = /^appium_agent_(snapshot|actions|scroll)$/;

// Both standalone profiles manage sessions. Focused extends the entire Refs catalog.
export const refsWithSessionTools: readonly RegExp[] = [refs, /^appium_session_management$/];
export const focusedTools: readonly RegExp[] = [
  ...refsWithSessionTools,
  /^appium_(alert|mobile_keyboard|screenshot)$/,
  /^appium_(app_lifecycle|context|get_page_source|find_element|gesture|perform_actions)$/,
];
export const focusedToolsWithTyping: readonly RegExp[] = [...focusedTools, /^appium_agent_type$/];

export type AgentMode = 'off' | 'refs' | 'focused';

/** Choose which discovered tools to offer the model for one turn. Server policy still applies. */
export function selectAgentTools<T extends {name: string}>(tools: readonly T[], mode: AgentMode): T[] {
  if (mode === 'off') {
    return tools.filter(({name}) => !name.startsWith('appium_agent_'));
  }
  if (mode === 'refs') {
    return tools.filter(({name}) => refs.test(name));
  }
  if (mode === 'focused') {
    return tools.filter(({name}) => focusedToolsWithTyping.some((rule) => rule.test(name)));
  }
  throw new TypeError('Unknown agent mode');
}
