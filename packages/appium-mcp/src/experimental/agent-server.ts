import {isDeepStrictEqual} from 'node:util';

import type {FastMCP} from 'fastmcp';

import {buildServer, type CreateAppiumMcpServerOptions} from '../create-server.js';
import type {SessionInfo} from '../session-store.js';
import AgentCompactPlugin from './agent-compact.js';
import {selectAgentTools, type AgentMode} from './agent-tools.js';
import type {Screen} from './observation.js';

type ServerMode = AgentMode | 'auto';
type RegisteredTool = Parameters<FastMCP['addTool']>[0];

export interface AgentServer extends Pick<FastMCP, 'start' | 'connect' | 'stop'> {
  /** Apply a catalog to every connection. Existing driver sessions stay open. */
  setMode(mode: ServerMode): void;
}

/** A host-controlled catalog shared by all clients of this server. */
export async function createAgentServer({
  mode = 'off',
  plugins = [],
  ...options
}: CreateAppiumMcpServerOptions & {mode?: ServerMode} = {}): Promise<AgentServer> {
  const agent = new AgentCompactPlugin();
  const catalog = new Map<string, RegisteredTool>();
  let publish: FastMCP['addTools'];
  const server = await buildServer({...options, plugins: [agent, ...plugins]}, (registry) => {
    // Capture only definitions that pass registration policies. They already include
    // logging, telemetry and plugin hooks, so publish them without wrapping again.
    publish = registry.addTools.bind(registry);
    registry.addTool = ((tool: RegisteredTool) => {
      catalog.delete(tool.name);
      catalog.set(tool.name, tool);
    }) as FastMCP['addTool'];
  });

  // Clients receive instructions once, even if the available tools change later.
  server.options.instructions = [
    'Use only listed tools. Start or attach an Appium session if needed and available. Prefer stable IDs over XPath.',
    agent.getInteractionInstructions(),
    options.additionalInstructions,
  ]
    .filter(Boolean)
    .join('\n');

  const tools = [...catalog.values()];
  let active: RegisteredTool[] = [];
  function setMode(next: ServerMode) {
    const selected = selectAgentTools(tools, next === 'auto' ? 'refs' : next);
    if (!selected.length) {
      throw new Error('No tools available for the requested agent mode');
    }
    // Re-arming auto also clears retry history when the catalog itself is unchanged.
    agent.onNavigation = next === 'auto' ? watchNavigation() : undefined;
    if (selected.length === active.length && selected.every((tool, i) => tool === active[i])) {
      return;
    }

    // Removing and then adding tools sends two change notifications. Publish once,
    // keeping each visible tool's original access check for discovery and dispatch.
    const visible = new Set(selected);
    publish(tools.map((tool) => (visible.has(tool) ? tool : {...tool, canAccess: () => false})));
    active = selected;
  }

  function watchNavigation(): NonNullable<AgentCompactPlugin['onNavigation']> {
    const reads = new WeakMap<SessionInfo, {screen: Screen; count: number}>();
    const misses = new WeakMap<SessionInfo, string>();
    return (session, event) => {
      switch (event.type) {
        case 'reset':
          reads.delete(session);
          misses.delete(session);
          break;
        case 'missed':
          setMode('focused');
          break;
        case 'unresolved':
          reads.delete(session);
          if (misses.get(session) === event.selector) {
            setMode('focused');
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
            setMode('focused');
          } else {
            reads.set(session, {screen, count});
          }
        }
      }
    };
  }

  setMode(mode);
  return {
    setMode,
    start: server.start.bind(server),
    connect: server.connect.bind(server),
    stop: server.stop.bind(server),
  };
}
