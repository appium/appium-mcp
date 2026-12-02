import {randomBytes} from 'node:crypto';

import {z} from 'zod';

import {elementClick, execute, findElements, getCurrentContext, getPageSource} from '../command.js';
import type {AppiumMcpCore, AppiumMcpPlugin, McpRegistry, ToolCallContext} from '../plugin.js';
import {isXCUITestDriverSession, type SessionInfo} from '../session-store.js';
import {
  errorResult,
  noActiveDriverSessionResult,
  readWebElementId,
  textResult,
  toolErrorMessage,
} from '../tools/tool-response.js';
import {controlsFromWda, controlsFromXml, wdaExcludedAttributes, type Control} from './snapshot.js';

const scope = {sessionId: z.string().optional()};
const snapshotArgs = z.object({...scope, since: z.string().optional().describe('Latest snapshot ID for a diff.')});
const tapArgs = z.object({...scope, snapshot: z.string(), ref: z.number().int().nonnegative()});

interface Snapshot {
  id: string;
  controls: Control[];
}

export default class AgentUiPlugin implements AppiumMcpPlugin {
  readonly name = 'experimental-agent-ui';
  readonly version = '0.1.0';
  private snapshots = new WeakMap<SessionInfo, Snapshot>();
  private busy = new WeakSet<SessionInfo>();
  private contextEpoch = new WeakMap<SessionInfo, number>();

  async beforeCall({toolName, args, session}: ToolCallContext) {
    if (toolName === 'appium_context' && args.action === 'switch') {
      const entry = session.getSessionInfo(typeof args.sessionId === 'string' ? args.sessionId : undefined);
      if (entry) {
        this.snapshots.delete(entry);
        this.contextEpoch.set(entry, (this.contextEpoch.get(entry) ?? 0) + 1);
      }
    }
  }

  register(registry: McpRegistry, core: AppiumMcpCore) {
    registry.addTool({
      name: 'appium_agent_snapshot',
      description:
        'Experimental native controls as [role,label] rows. A ref is its zero-based row index. With since, resize rows to length and apply [ref,row] updates.',
      parameters: snapshotArgs,
      annotations: {readOnlyHint: true},
      execute: async (args) => {
        const {sessionId, since} = snapshotArgs.parse(args);
        return this.observe(core, sessionId, since);
      },
    });
    registry.addTool({
      name: 'appium_agent_tap',
      description:
        'Tap one ref from the latest experimental native snapshot and return a diff. On an uncertain outcome, inspect the UI before retrying.',
      parameters: tapArgs,
      annotations: {readOnlyHint: false, idempotentHint: false},
      execute: async (args) => {
        const {sessionId, snapshot, ref} = tapArgs.parse(args);
        return this.observe(core, sessionId, snapshot, ref);
      },
    });
  }

  private async observe(core: AppiumMcpCore, sessionId?: string, base?: string, ref?: number) {
    const session = core.getSessionInfo(sessionId);
    if (!session || session.isDeletingSession) {
      return noActiveDriverSessionResult(sessionId);
    }
    if (this.busy.has(session)) {
      return errorResult('Session busy. Wait for the pending operation.');
    }
    const previous = this.snapshots.get(session);
    if (base !== undefined && previous?.id !== base) {
      return errorResult('Stale snapshot. Request a full snapshot.');
    }
    const target = ref === undefined ? undefined : previous?.controls[ref];
    if (ref !== undefined && !target) {
      return errorResult('Unknown ref. Check the snapshot rows.');
    }

    this.busy.add(session);
    this.snapshots.delete(session);
    const epoch = this.contextEpoch.get(session);
    const checkScope = async () => {
      if (
        (await getCurrentContext(session.driver)) !== 'NATIVE_APP' ||
        core.getSessionInfo(session.sessionId) !== session ||
        session.isDeletingSession ||
        this.contextEpoch.get(session) !== epoch
      ) {
        throw new Error('Session or native context changed');
      }
    };
    let stage = 'No action dispatched';
    try {
      await checkScope();
      if (target) {
        const matches = await findElements(session.driver, 'xpath', target.selector);
        const id = Array.isArray(matches) && matches.length === 1 && readWebElementId(matches[0]);
        if (!id) {
          throw new Error('Control disappeared or is ambiguous');
        }
        await checkScope();
        stage = 'Tap outcome unknown';
        await elementClick(session.driver, id);
        stage = 'Tap completed, observation failed';
      }
      const xcuitest =
        isXCUITestDriverSession(session.driver) || session.metadata.automationName?.toLowerCase() === 'xcuitest';
      const controls = xcuitest
        ? controlsFromWda(
            await execute(session.driver, 'mobile: source', {
              format: 'json',
              excludedAttributes: wdaExcludedAttributes,
            }),
          )
        : controlsFromXml(await getPageSource(session.driver));
      await checkScope();
      const id = randomBytes(9).toString('base64url');
      const rows = controls.map(({row}) => row);
      const result =
        base !== undefined && previous
          ? {
              snapshot: id,
              base,
              length: rows.length,
              updates: rows.flatMap((row, index) => {
                const old = previous.controls[index]?.row;
                return old && old[0] === row[0] && old[1] === row[1] ? [] : [[index, row]];
              }),
            }
          : {snapshot: id, rows};
      this.snapshots.set(session, {id, controls});
      return textResult(JSON.stringify(result));
    } catch (err) {
      return errorResult(`${stage}. ${toolErrorMessage(err)}. Request a full snapshot.`);
    } finally {
      this.busy.delete(session);
    }
  }
}
