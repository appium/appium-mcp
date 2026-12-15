import type {FastMCP} from 'fastmcp';

import {buildServer, type CreateAppiumMcpServerOptions} from '../create-server.js';
import AgentCompactPlugin from './agent-compact.js';
import {selectAgentTools, type AgentMode} from './agent-tools.js';

type RegisteredTool = Parameters<FastMCP['addTool']>[0];

export interface AgentServer extends Pick<FastMCP, 'start' | 'connect' | 'stop'> {
  /** Apply a catalog to every connection. Existing driver sessions stay open. */
  setMode(mode: AgentMode): void;
}

/** A host-controlled catalog shared by all clients of this server. */
export async function createAgentServer({
  mode = 'off',
  plugins = [],
  ...options
}: CreateAppiumMcpServerOptions & {mode?: AgentMode} = {}): Promise<AgentServer> {
  const catalog = new Map<string, RegisteredTool>();
  let publish: FastMCP['addTools'];
  const server = await buildServer({...options, plugins: [new AgentCompactPlugin(), ...plugins]}, (registry) => {
    // Capture only definitions that pass registration policies. They already include
    // logging, telemetry and plugin hooks, so publish them without wrapping again.
    publish = registry.addTools.bind(registry);
    registry.addTool = ((tool: RegisteredTool) => {
      catalog.delete(tool.name);
      catalog.set(tool.name, tool);
    }) as FastMCP['addTool'];
  });

  const tools = [...catalog.values()];
  let active = new Set<string>();
  function setMode(next: AgentMode) {
    const selected = selectAgentTools(tools, next);
    if (!selected.length) {
      throw new Error('No tools available for the requested agent mode');
    }
    const names = new Set(selected.map(({name}) => name));
    const removed = [...active].filter((name) => !names.has(name));
    if (removed.length) {
      server.removeTools(removed);
    }
    if (selected.some(({name}) => !active.has(name))) {
      // Republish the whole selection in registration order, independent of the previous mode.
      publish(selected);
    }
    active = names;
  }

  setMode(mode);
  return {
    setMode,
    start: server.start.bind(server),
    connect: server.connect.bind(server),
    stop: server.stop.bind(server),
  };
}
