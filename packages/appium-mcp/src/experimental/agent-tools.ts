// Keep this entry point independent of the server and its driver dependencies.
const refs = /^appium_agent_(snapshot|actions|scroll)$/;
export const refsWithSessionTools: readonly RegExp[] = [refs, /^appium_session_management$/];
const interactions = [refs, /^appium_(alert|mobile_keyboard|screenshot)$/];
export const focusedTools: readonly RegExp[] = [
  ...interactions,
  /^appium_(session_management|app_lifecycle|context|get_page_source|find_element|gesture|perform_actions)$/,
];

export const focusedToolsWithTyping: readonly RegExp[] = [...focusedTools, /^appium_agent_type$/];

export type AgentMode = 'off' | 'focused' | 'interaction' | 'refs';

/** Choose which discovered tools to offer the model for one turn. Server policy still applies. */
export function selectAgentTools<T extends {name: string}>(tools: readonly T[], mode: AgentMode): T[] {
  if (mode === 'off') {
    return tools.filter(({name}) => !name.startsWith('appium_agent_'));
  }
  if (mode === 'refs') {
    return tools.filter(({name}) => refs.test(name));
  }
  if (mode !== 'focused' && mode !== 'interaction') {
    throw new TypeError('Unknown agent mode');
  }
  const rules = mode === 'focused' ? focusedToolsWithTyping : interactions;
  return tools.filter(({name}) => rules.some((rule) => rule.test(name)));
}
