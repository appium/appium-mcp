import {randomBytes} from 'node:crypto';

import {z} from 'zod';

import {execute, getCurrentContext, getPageSource} from '../command.js';
import type {AppiumMcpCore, AppiumMcpPlugin, McpRegistry, ToolCallContext} from '../plugin.js';
import {isAndroidUiautomator2DriverSession, isXCUITestDriverSession, type SessionInfo} from '../session-store.js';
import {performVerticalScroll} from '../tools/gestures/handlers/swipe-scroll.js';
import {errorResult, noActiveDriverSessionResult, textResult, toolErrorMessage} from '../tools/tool-response.js';
import {performRefActions, ref, snapshotScope, type AgentAction} from './agent-action.js';
import {newScreenText, snapshotResponse, type Screen, type Snapshot} from './observation.js';
import {controlsFromWda, controlsFromXml, editableRoles, wdaExcludedAttributes, type Control} from './snapshot.js';

const scope = {sessionId: z.string().optional()};
const snapshotArgs = z.object({...scope, since: z.string().optional().describe('Latest snapshot ID for a diff.')});
const tapArgs = z.object({...snapshotScope, ref});

export type {AgentAction} from './agent-action.js';

interface ScrollRequest {
  direction: 'up' | 'down';
  untilLabel?: string;
}

export default class AgentUiPlugin implements AppiumMcpPlugin {
  protected readonly refLongPressMs?: number;
  protected readonly adaptive: boolean = false;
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
    this.registerSnapshot(registry, core);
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

  protected registerSnapshot(registry: McpRegistry, core: AppiumMcpCore) {
    registry.addTool({
      name: 'appium_agent_snapshot',
      description:
        'Native [role,label,checked?] rows. Ref = zero-based index. Replace rows or verify base, resize to length and apply [ref,row] updates.',
      parameters: snapshotArgs,
      annotations: {readOnlyHint: true},
      execute: async (args) => {
        const {sessionId, since} = snapshotArgs.parse(args);
        return this.observe(core, sessionId, since);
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
      if ((step.action === 'type' || step.action === 'clear') && !editableRoles.has(target.row[0])) {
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
    const progress = {completed: 0, stage: 'No action dispatched'};
    try {
      await checkScope();
      const automation = session.metadata.automationName?.toLowerCase();
      const xcuitest = isXCUITestDriverSession(session.driver) || automation === 'xcuitest';
      const uiautomator2 = isAndroidUiautomator2DriverSession(session.driver) || automation === 'uiautomator2';
      if (steps.length) {
        await performRefActions(
          {driver: session.driver, xcuitest, uiautomator2},
          steps,
          targets,
          checkScope,
          progress,
          this.refLongPressMs,
        );
      }
      const collectText = this.adaptive && (xcuitest || uiautomator2);
      const readScreen = async (): Promise<Screen> => {
        const staticText = collectText ? new Set<string>() : undefined;
        if (!xcuitest) {
          return {controls: controlsFromXml(await getPageSource(session.driver), staticText), staticText};
        }
        const source = await execute(session.driver, 'mobile: source', {
          format: 'json',
          excludedAttributes: wdaExcludedAttributes,
        });
        return {controls: controlsFromWda(source, staticText, this.adaptive), staticText};
      };
      // A targeted scroll first checks the live screen: the app may have moved since the base.
      let screen: Screen = scroll && !scroll.untilLabel ? {controls: []} : await readScreen();
      let scrolls = 0;
      if (scroll) {
        const limit = scroll.untilLabel ? 4 : 1;
        while (scrolls < limit && !screen.controls.some(({row}) => row[1] === scroll.untilLabel)) {
          await checkScope();
          progress.stage = `Scroll outcome unknown after ${scrolls} confirmed scrolls`;
          if (xcuitest) {
            // XCTest's mobile: scroll can hold a row long enough to activate its long-press recognizer.
            const direction = scroll.direction === 'down' ? 'up' : 'down';
            await execute(session.driver, 'mobile: swipe', {direction});
          } else {
            await performVerticalScroll(session.driver, {direction: scroll.direction, distance: 1});
          }
          scrolls++;
          progress.stage = `Scroll completed (${scrolls}), observation failed`;
          screen = await readScreen();
        }
      }
      await checkScope();
      const id = randomBytes(9).toString('base64url');
      const result = snapshotResponse(id, screen.controls, base ? previous : undefined, this.adaptive, {
        ...(scroll ? {scrolls} : progressUnit ? {completed: progress.completed} : {}),
        ...(progress.completed || scrolls ? newScreenText(screen, previous) : {}),
      });
      this.snapshots.set(session, {id, ...screen});
      return textResult(result);
    } catch (err) {
      const prefix = progressUnit ? `Confirmed ${progress.completed}/${steps.length} ${progressUnit}. ` : '';
      return errorResult(`${prefix}${progress.stage}. ${toolErrorMessage(err)}. Request a full snapshot.`);
    } finally {
      this.busy.delete(session);
    }
  }
}
