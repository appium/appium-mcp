import AgentCompactPlugin from './agent-compact.js';
import {focusedTools} from './agent-tools.js';

/** Compact interactions with a smaller catalog for prepared native devices. */
export default class AgentFocusedPlugin extends AgentCompactPlugin {
  getToolAllowlist(): readonly RegExp[] {
    return focusedTools;
  }
}
