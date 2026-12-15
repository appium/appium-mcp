// Keep this entry point independent of the server and its driver dependencies.
const interactions = [/^appium_agent_(snapshot|actions|scroll)$/, /^appium_(alert|mobile_keyboard|screenshot)$/];
export const focusedTools: readonly RegExp[] = [
  ...interactions,
  /^appium_(session_management|app_lifecycle|context|get_page_source|find_element|gesture)$/,
];

/** Choose which discovered tools to offer the model for one turn. Server policy still applies. */
export function selectAgentTools<T extends {name: string}>(
  tools: readonly T[],
  mode: 'off' | 'focused' | 'interaction',
): T[] {
  if (mode === 'off') {
    return tools.filter(({name}) => !name.startsWith('appium_agent_'));
  }
  const rules = mode === 'focused' ? focusedTools : interactions;
  return tools.filter(({name}) => rules.some((rule) => rule.test(name)));
}
