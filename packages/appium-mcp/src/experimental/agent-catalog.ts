import {isDeepStrictEqual} from 'node:util';

import {prepareToolCatalog, type PublishTools} from '../create-server.js';
import type {SessionInfo} from '../session-store.js';
import {selectAgentTools, type AgentMode} from './agent-tools.js';
import {AgentUiPlugin} from './agent-ui.js';
import type {Screen} from './observation.js';

export type ServerMode = AgentMode | 'auto';

/** A server-wide catalog. Each instance belongs to one server. */
export class AgentCatalogPlugin extends AgentUiPlugin {
  constructor(private readonly initialMode: ServerMode) {
    super();
  }

  private select?: (mode: AgentMode) => void;

  [prepareToolCatalog](tools: readonly {name: string}[], publish: PublishTools) {
    this.select = (mode) => publish(selectAgentTools(tools, mode).map(({name}) => name));
    this.setMode(this.initialMode);
  }

  setMode(next: ServerMode) {
    if (!this.select) {
      throw new Error('Agent catalog is not initialized');
    }
    this.select(next === 'auto' ? 'refs' : next);
    // Re-arming Auto clears retry history even if the selection is unchanged.
    this.onNavigation = next === 'auto' ? this.watchNavigation() : undefined;
  }

  private watchNavigation(): NonNullable<AgentUiPlugin['onNavigation']> {
    const reads = new WeakMap<SessionInfo, {screen: Screen; count: number}>();
    const misses = new WeakMap<SessionInfo, string>();
    return (session, event) => {
      switch (event.type) {
        case 'reset':
          reads.delete(session);
          misses.delete(session);
          break;
        case 'missed':
          this.setMode('focused');
          break;
        case 'unresolved':
          reads.delete(session);
          if (misses.get(session) === event.selector) {
            this.setMode('focused');
          } else {
            misses.set(session, event.selector);
          }
          break;
        case 'read': {
          // A second read may simply confirm an outcome. A new screen breaks
          // the retry streak, as do explicit verification reads and actions.
          const {screen} = event;
          const last = reads.get(session);
          const count = last && isDeepStrictEqual(last.screen, screen) ? last.count + 1 : 1;
          if ((!screen.controls.length && !screen.staticText?.size) || count >= 3) {
            this.setMode('focused');
          } else {
            reads.set(session, {screen, count});
          }
        }
      }
    };
  }
}
