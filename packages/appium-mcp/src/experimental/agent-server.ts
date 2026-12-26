import type {FastMCP} from 'fastmcp';

import {createAppiumMcpServer, type CreateAppiumMcpServerOptions} from '../create-server.js';
import {AgentCatalogPlugin, type ServerMode} from './agent-catalog.js';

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
  const agent = new AgentCatalogPlugin(mode);
  const server = await createAppiumMcpServer({...options, plugins: [agent, ...plugins]});

  // Clients receive instructions once, even if the available tools change later.
  server.options.instructions = [
    'Use only listed tools. Start or attach an Appium session if needed and available. Prefer stable IDs over XPath.',
    agent.getInteractionInstructions(),
    options.additionalInstructions,
  ]
    .filter(Boolean)
    .join('\n');

  return {
    setMode: agent.setMode.bind(agent),
    start: server.start.bind(server),
    connect: server.connect.bind(server),
    stop: server.stop.bind(server),
  };
}
