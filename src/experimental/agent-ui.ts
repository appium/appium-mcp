import {randomBytes} from 'node:crypto';

import {z} from 'zod';

import {
  clearElement,
  elementClick,
  execute,
  setValue,
  findElements,
  getCurrentContext,
  getPageSource,
} from '../command.js';
import type {AppiumMcpCore, AppiumMcpPlugin, McpRegistry, ToolCallContext} from '../plugin.js';
import {isXCUITestDriverSession, type SessionInfo} from '../session-store.js';
import {performVerticalScroll} from '../tools/gestures/handlers/swipe-scroll.js';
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

export type AgentAction = {action: 'tap' | 'clear'; ref: number} | {action: 'type'; ref: number; text: string};

interface ScrollRequest {
  direction: 'up' | 'down';
  untilLabel?: string;
}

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
        'Experimental native controls as [role,label] rows (iOS switches append checked as a boolean when known). A ref is its zero-based row index. With since, resize rows to length and apply [ref,row] updates.',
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
        return this.observe(core, sessionId, snapshot, [{action: 'tap', ref}]);
      },
    });
  }

  protected async observe(
    core: AppiumMcpCore,
    sessionId?: string,
    base?: string,
    steps: AgentAction[] = [],
    progressUnit?: 'taps' | 'actions',
    scroll?: ScrollRequest,
  ) {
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
    const targets: Control[] = [];
    for (const step of steps) {
      const target = previous?.controls[step.ref];
      if (!target) {
        return errorResult('Unknown ref. Check the snapshot rows.');
      }
      if (step.action !== 'tap' && !['EditText', 'TextField', 'SecureTextField'].includes(target.row[0])) {
        return errorResult('Text entry and clear require an editable field ref.');
      }
      targets.push(target);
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
    const resolveId = async (selector: string) => {
      const matches = await findElements(session.driver, 'xpath', selector);
      const id = Array.isArray(matches) && matches.length === 1 && readWebElementId(matches[0]);
      if (!id) {
        throw new Error('Control disappeared or is ambiguous');
      }
      return id;
    };
    let completed = 0;
    let stage = 'No action dispatched';
    try {
      await checkScope();
      // Bind all targets before the first mutation. Never substitute a new
      // WebDriver element with the same label after an earlier tap.
      const bound = new Map<Control, string>();
      const edited = new Set<Control>();
      for (const target of targets) {
        if (!bound.has(target)) {
          bound.set(target, await resolveId(target.selector));
        }
      }
      for (const [i, target] of targets.entries()) {
        const id = bound.get(target);
        if (!id) {
          throw new Error('Missing bound element');
        }
        const step = steps[i];
        const name = step.action === 'tap' ? 'Tap' : step.action === 'type' ? 'Text entry' : 'Clear';
        stage = completed ? `Next ${name.toLowerCase()} not dispatched` : 'No action dispatched';
        if (targets.length > 1) {
          await checkScope();
          const selector = edited.has(target) ? (target.afterEditSelector ?? target.selector) : target.selector;
          if ((await resolveId(selector)) !== id) {
            throw new Error('Target was replaced');
          }
        }
        await checkScope();
        stage = `${name} outcome unknown`;
        switch (step.action) {
          case 'tap':
            await elementClick(session.driver, id);
            break;
          case 'clear':
            await clearElement(session.driver, id);
            break;
          case 'type':
            // A driver error may echo sendKeys arguments.
            try {
              await setValue(session.driver, id, step.text);
            } catch {
              throw new Error('Driver failed to enter text');
            }
            break;
        }
        if (step.action !== 'tap') {
          edited.add(target);
        }
        completed++;
        stage = `${name} completed, observation failed`;
      }
      const xcuitest =
        isXCUITestDriverSession(session.driver) || session.metadata.automationName?.toLowerCase() === 'xcuitest';
      const readControls = async () =>
        xcuitest
          ? controlsFromWda(
              await execute(session.driver, 'mobile: source', {
                format: 'json',
                excludedAttributes: wdaExcludedAttributes,
              }),
            )
          : controlsFromXml(await getPageSource(session.driver));
      let controls: Control[];
      let scrolls = 0;
      if (scroll) {
        // Re-read before searching: the app may have moved independently since the base snapshot.
        controls = scroll.untilLabel ? await readControls() : [];
        const limit = scroll.untilLabel ? 4 : 1;
        while (scrolls < limit && !controls.some(({row}) => row[1] === scroll.untilLabel)) {
          await checkScope();
          stage = `Scroll outcome unknown after ${scrolls} confirmed scrolls`;
          if (xcuitest) {
            // XCTest's mobile: scroll can hold a row long enough to activate its long-press recognizer.
            const direction = scroll.direction === 'down' ? 'up' : 'down';
            await execute(session.driver, 'mobile: swipe', {direction});
          } else {
            await performVerticalScroll(session.driver, {direction: scroll.direction, distance: 1});
          }
          scrolls++;
          stage = `Scroll completed (${scrolls}), observation failed`;
          controls = await readControls();
        }
      } else {
        controls = await readControls();
      }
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
                return old && old[0] === row[0] && old[1] === row[1] && old[2] === row[2] ? [] : [[index, row]];
              }),
            }
          : {snapshot: id, rows};
      this.snapshots.set(session, {id, controls});
      if (scroll) {
        return textResult(JSON.stringify({...result, scrolls}));
      }
      return textResult(JSON.stringify(progressUnit ? {...result, completed} : result));
    } catch (err) {
      const progress = progressUnit ? `Confirmed ${completed}/${steps.length} ${progressUnit}. ` : '';
      return errorResult(`${progress}${stage}. ${toolErrorMessage(err)}. Request a full snapshot.`);
    } finally {
      this.busy.delete(session);
    }
  }
}
