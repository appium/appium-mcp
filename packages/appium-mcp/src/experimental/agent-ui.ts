import {randomBytes} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {isDeepStrictEqual} from 'node:util';

import {z} from 'zod';

import {adapterFor} from '../drivers/adapter.js';
import type {AppiumMcpCore, AppiumMcpPlugin, McpRegistry, ToolCallContext} from '../plugin.js';
import {isAndroidUiautomator2DriverSession, isXCUITestDriverSession, type SessionInfo} from '../session-store.js';
import {FLIPPED_DIRECTION, performScreenScroll} from '../tools/gestures/handlers/swipe-scroll.js';
import {errorResult, noActiveDriverSessionResult, textResult, toolErrorMessage} from '../tools/tool-response.js';
import {readBooleanEnv} from '../utils/env.js';
import {
  describeRefGestures,
  prepareHorizontalSwipe,
  performRefActions,
  actionStep,
  UnresolvedRefError,
  type AgentAction,
  type AgentDriver,
} from './agent-action.js';
import {desktopObservation} from './desktop.js';
import {enterIosText, IosTextEntryError, type TextEntry} from './ios-text.js';
import {screenText, snapshotResponse, type Screen, type Snapshot} from './observation.js';
import {
  androidAttributeNames,
  AndroidSnapshotAttributes,
  controlsFromWda,
  controlsFromXml,
  editableRoles,
  locatorFields,
  targetLocator,
  wdaSourceExclusions,
  type Control,
} from './snapshot.js';
import {WebviewTimeline} from './webview-timeline.js';

const scope = {sessionId: z.string().optional()};
const snapshotScope = {...scope, snapshot: z.string()};
const locatorLabel = z.string().min(1).max(96);
export const locatorQuery = z
  .union([locatorLabel, z.array(locatorLabel).min(1).max(8)])
  .optional()
  .describe(
    'Exact label or 1–8 labels. String returns target, array returns targets in order. Verify uniqueness before use.',
  );
const snapshotArgs = z.object({
  ...scope,
  since: z.string().optional().describe('Latest snapshot ID for a diff.'),
  locatorFor: locatorQuery,
  webview: z
    .enum(['start', 'mark', 'diff'])
    .optional()
    .describe(
      'WebView: start before action, mark on failure, diff for live state + changes. Fetch source only for missing details.',
    ),
  includeText: z
    .boolean()
    .optional()
    .describe('Native: include up to three status labels. WebView always includes text.'),
  attributes: z
    .array(z.enum(androidAttributeNames))
    .min(1)
    .max(androidAttributeNames.length)
    .optional()
    .describe(
      'UiAutomator2: return current attributes by ref and textAttributes by text index, including unchanged rows.',
    ),
});

const actionsArgs = z.object({
  ...snapshotScope,
  steps: z.array(actionStep).min(1).max(8),
  untilLabel: z
    .string()
    .min(1)
    .optional()
    .describe(
      'After the batch, check for this exact row or status label. Re-read at most twice without replaying steps.',
    ),
  includeGesture: z
    .boolean()
    .optional()
    .describe('Include reusable gesture descriptions by action name for drag, long_press, double_tap and pinch_zoom.'),
});
const scrollArgs = z.object({
  ...snapshotScope,
  direction: z.enum(['up', 'down', 'left', 'right']).describe('Direction to reveal, opposite the swipe.'),
  anchorRef: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('Left/right: swipe within the visible bounds of a wide card ref.'),
  includeGesture: z
    .boolean()
    .optional()
    .describe('With anchorRef: include a reusable W3C swipe formula for test generation.'),
  nestedSwipe: z
    .boolean()
    .optional()
    .describe(
      'UiAutomator2 only: try once if a parent took the swipe. Recheck the child anchorRef first. No untilLabel.',
    ),
  untilLabel: z.string().min(1).optional().describe('Exact compact row label to reveal.'),
});

type ScrollRequest = Omit<z.infer<typeof scrollArgs>, 'sessionId' | 'snapshot'>;

interface ObservationRequest {
  webview?: 'start' | 'mark' | 'diff';
  entry?: TextEntry;
  base?: string;
  steps?: AgentAction[];
  untilLabel?: string;
  includeGesture?: boolean;
  scroll?: ScrollRequest;
  includeText?: boolean;
  locatorFor?: z.infer<typeof locatorQuery>;
  report?: {
    refs?: number[];
    projection?: AndroidSnapshotAttributes;
    render: (before: Snapshot, after: Screen, session: SessionInfo) => string;
  };
  attributes?: (typeof androidAttributeNames)[number][];
}

type NavigationEvent =
  | {type: 'read'; screen: Screen}
  | {type: 'unresolved'; selector: string}
  | {type: 'reset' | 'missed'};

// Clients can switch from ref actions to built-ins without starting another session.
// Invalidate before dispatch because even a failed command may have changed the UI.
function changesScreen(tool: string, action: unknown) {
  switch (tool) {
    case 'appium_context':
      return action === 'switch';
    case 'appium_alert':
      return action === 'accept' || action === 'dismiss';
    case 'appium_mobile_keyboard':
      return action === 'hide';
    case 'appium_orientation':
      return action === 'set';
    case 'appium_app_lifecycle':
      return action !== 'list' && action !== 'is_installed' && action !== 'query_state';
    case 'appium_gesture':
    case 'appium_perform_actions':
    case 'appium_drag_and_drop':
    case 'appium_set_value':
    case 'appium_mobile_press_key':
    case 'appium_mobile_device_control':
      return true;
    default:
      return false;
  }
}

export class AgentUiPlugin implements AppiumMcpPlugin {
  protected inputRefs = false;
  private readonly refLongPressMs = readBooleanEnv('APPIUM_MCP_EXPERIMENTAL_SHORT_HOLD', false) ? 800 : undefined;
  readonly name = 'experimental-agent-ui';
  readonly version = '0.1.0';
  // The host may opt into expanding discovery after a failed navigation attempt.
  onNavigation?: (session: SessionInfo, event: NavigationEvent) => void;
  private snapshots = new WeakMap<SessionInfo, Snapshot>();
  private timeline = new WebviewTimeline();
  private busy = new WeakSet<SessionInfo>();
  private screenEpoch = new WeakMap<SessionInfo, number>();

  protected currentEpoch(session: SessionInfo) {
    return this.screenEpoch.get(session) ?? 0;
  }

  protected isObserving(session: SessionInfo) {
    return this.busy.has(session);
  }

  protected latestSnapshot(session: SessionInfo) {
    return this.snapshots.get(session);
  }

  protected clearTimelines(session: SessionInfo) {
    this.timeline.clear(session);
  }

  async beforeCall({toolName, args, session}: ToolCallContext) {
    if (changesScreen(toolName, args.action)) {
      const entry = session.getSessionInfo(typeof args.sessionId === 'string' ? args.sessionId : undefined);
      if (entry) {
        this.onNavigation?.(entry, {type: 'reset'});
        this.snapshots.delete(entry);
        if (toolName === 'appium_context' || toolName === 'appium_app_lifecycle') {
          this.clearTimelines(entry);
        }
        this.screenEpoch.set(entry, this.currentEpoch(entry) + 1);
      }
    }
  }

  getInteractionInstructions() {
    return '- Prefer snapshots and ref actions for native UI and desktop browsers. Desktop refs support tap only. Use standard tools otherwise.';
  }

  register(registry: McpRegistry, core: AppiumMcpCore) {
    registry.addTool({
      name: 'appium_agent_snapshot',
      description:
        '[role,label,checked?] rows. Ref = zero-based index. Replace rows or verify base, resize to length and apply [ref,row] updates.' +
        ' WebView diff: apply changes to initial rows. Replaced = new element ID.',
      parameters: snapshotArgs,
      annotations: {readOnlyHint: true},
      execute: async (args) => {
        const {sessionId, since, ...options} = snapshotArgs.parse(args);
        return this.observe(core, sessionId, {base: since, ...options});
      },
    });
    registry.addTool({
      name: 'appium_agent_scroll',
      description:
        'Scroll once or until an exact label appears (up to four scrolls). Use returned refs for the next action.',
      parameters: scrollArgs,
      annotations: {readOnlyHint: false, idempotentHint: false},
      execute: async (args) => {
        const {sessionId, snapshot, ...scroll} = scrollArgs.parse(args);
        return this.observe(core, sessionId, {base: snapshot, scroll});
      },
    });
    registry.addTool({
      name: 'appium_agent_actions',
      description:
        'Run 1–8 steps using latest snapshot refs. Check rows, updates and new text for the outcome. The completed count confirms steps only. Report unverified saves as attempts. Inspect after failure.',
      parameters: actionsArgs,
      annotations: {readOnlyHint: false, idempotentHint: false},
      execute: async (args) => {
        const {sessionId, snapshot, ...actions} = actionsArgs.parse(args);
        return this.observe(core, sessionId, {base: snapshot, ...actions});
      },
    });
  }

  protected async observe(
    core: Pick<AppiumMcpCore, 'getSessionInfo'>,
    sessionId: string | undefined,
    {
      entry,
      base,
      steps = [],
      untilLabel,
      includeGesture,
      scroll,
      includeText,
      attributes,
      report,
      webview,
      locatorFor,
    }: ObservationRequest,
  ) {
    const session = core.getSessionInfo(sessionId);
    if (!session || session.isDeletingSession) {
      return noActiveDriverSessionResult(sessionId);
    }
    if (this.isObserving(session)) {
      return errorResult('Session busy. Wait for the pending operation.');
    }
    if (webview) {
      if (locatorFor !== undefined) {
        return errorResult('WebView timeline rows do not have actionable refs.');
      }
      if (base !== undefined) {
        return errorResult('Use since only with native snapshots.');
      }
      this.snapshots.delete(session);
      this.busy.add(session);
      const epoch = this.currentEpoch(session);
      try {
        const result = await this.timeline.capture(
          session,
          webview,
          () =>
            core.getSessionInfo(session.sessionId) === session &&
            !session.isDeletingSession &&
            this.currentEpoch(session) === epoch,
        );
        return textResult(JSON.stringify(result));
      } catch (err) {
        return errorResult(toolErrorMessage(err));
      } finally {
        this.busy.delete(session);
      }
    }
    const previous = this.snapshots.get(session);
    if (base !== undefined && previous?.id !== base) {
      return errorResult('Stale snapshot. Request a full snapshot.');
    }
    if (report?.refs?.some((ref) => !previous?.controls[ref])) {
      return errorResult('Unknown pre-operation ref. Check the baseline rows.');
    }
    const controls = previous?.controls ?? [];
    const anchor = scroll?.anchorRef === undefined ? undefined : controls[scroll.anchorRef];
    if (scroll?.anchorRef !== undefined && (!anchor || (scroll.direction !== 'left' && scroll.direction !== 'right'))) {
      return errorResult('Use a current anchorRef with left or right scrolling.');
    }
    if (scroll?.includeGesture && !anchor) {
      return errorResult('includeGesture requires anchorRef for a horizontal swipe.');
    }
    if (scroll?.nestedSwipe && (!anchor?.nestedScroll || scroll.untilLabel !== undefined)) {
      return errorResult('nestedSwipe requires an anchorRef inside nested scroll containers and no untilLabel.');
    }
    for (const step of steps) {
      const target = controls[step.ref];
      if (!target || (step.action === 'drag' && !controls[step.toRef])) {
        return errorResult('Unknown ref. Check the snapshot rows.');
      }
      if ((step.action === 'type' || step.action === 'clear') && !editableRoles.has(target.row[0])) {
        return errorResult('Text entry and clear require an editable field ref.');
      }
      if (step.action === 'drag' && step.ref === step.toRef) {
        return errorResult('Drag requires two distinct refs.');
      }
    }

    this.busy.add(session);
    this.snapshots.delete(session);
    const epoch = this.screenEpoch.get(session);
    const observer = this.onNavigation;
    // A host can change mode while a driver command is pending.
    const notify = (event: NavigationEvent) => {
      if (observer === this.onNavigation) {
        observer?.(session, event);
      }
    };
    const desktop = desktopObservation(session);
    let windowHandle = base ? previous?.windowHandle : undefined;
    const checkScope = async () => {
      if (desktop) {
        const current = await desktop.window();
        windowHandle ??= current;
        if (windowHandle !== current) {
          throw new Error('Desktop window changed');
        }
      }
      if (
        (!desktop && (await adapterFor(session.driver).getCurrentContext()) !== 'NATIVE_APP') ||
        core.getSessionInfo(session.sessionId) !== session ||
        session.isDeletingSession ||
        this.screenEpoch.get(session) !== epoch
      ) {
        throw new Error('Session, screen or native context changed');
      }
    };
    const progress = {completed: 0, stage: 'No action dispatched'};
    try {
      if (desktop && (entry || scroll || steps.some((step) => step.action !== 'tap'))) {
        throw new Error('Desktop observations support tap steps only');
      }
      await checkScope();
      const automation = session.metadata.automationName?.toLowerCase();
      const device = {
        desktop,
        driver: session.driver,
        capabilities: session.metadata.capabilities,
        xcuitest: isXCUITestDriverSession(session.driver) || automation === 'xcuitest',
        uiautomator2: isAndroidUiautomator2DriverSession(session.driver) || automation === 'uiautomator2',
      };
      const readback = entry ? await enterIosText(device, entry, checkScope, progress) : undefined;
      if (entry) {
        progress.stage = 'Text sent, observation failed';
      }
      if (steps.length) {
        await performRefActions(device, steps, controls, checkScope, progress, this.refLongPressMs);
      }
      const afterTap = device.uiautomator2 && steps.at(-1)?.action === 'tap';
      const projection = device.uiautomator2
        ? (report?.projection ?? (attributes && new AndroidSnapshotAttributes(attributes)))
        : undefined;
      const {screen, scrolls, gesture} = await readObservation(
        device,
        scroll && {...scroll, anchor},
        checkScope,
        progress,
        {beforeTap: afterTap ? previous : undefined, untilLabel},
        this.inputRefs,
        projection,
      );
      await checkScope();
      const baseline = base ? previous : undefined;
      if (report && baseline) {
        // Evidence is not an actionable snapshot. Leave old refs invalidated.
        notify({type: 'reset'});
        return textResult(report.render(baseline, screen, session));
      }
      const id = randomBytes(9).toString('base64url');
      // A read can catch delayed feedback. A fresh text-only screen has no refs to explain it.
      const feedback = scroll ? scrolls > 0 : baseline !== undefined || screen.controls.length === 0;
      const status = feedback || includeText ? screenText(screen, includeText ? undefined : baseline) : {};
      const missed = scroll?.untilLabel && !hasScrollTarget(screen, scroll);
      const result = snapshotResponse(id, screen.controls, baseline, {
        ...(entry ? {readback} : {}),
        ...(scroll ? {scrolls} : steps.length ? {completed: progress.completed} : {}),
        ...(gesture ? {gesture} : {}),
        ...(includeGesture ? {gestures: describeRefGestures(steps, device, this.refLongPressMs)} : {}),
        ...(missed ? {targetReached: false} : {}),
        ...(untilLabel ? {targetReached: hasActionLabel(screen, untilLabel)} : {}),
        ...status,
        ...locatorFields(locatorFor, (label) => targetLocator(screen.controls, label)),
        ...projection?.project(screen.controls, status.text),
      });
      this.snapshots.set(session, {id, windowHandle, ...screen});
      if (missed) {
        notify({type: 'missed'});
      } else if (!entry && !steps.length && !scroll && !base && !includeText && !projection && !locatorFor) {
        notify({type: 'read', screen});
      } else {
        notify({type: 'reset'});
      }
      return textResult(result);
    } catch (err) {
      if (err instanceof UnresolvedRefError && !progress.completed) {
        notify({type: 'unresolved', selector: err.selector});
      } else {
        notify({type: 'reset'});
      }
      const prefix = steps.length ? `Confirmed ${progress.completed}/${steps.length} actions. ` : '';
      const reason = err instanceof IosTextEntryError ? `[${err.code}] ${err.message}` : toolErrorMessage(err);
      return errorResult(`${prefix}${progress.stage}. ${reason}. Request a full snapshot.`);
    } finally {
      this.busy.delete(session);
    }
  }
}

function mayBeTransitioning(before: Snapshot, after: Screen) {
  if (after.controls.length > before.controls.length || screenText(after, before).text) {
    return false;
  }
  if (after.controls.length <= 1 && before.controls.length >= 4) {
    return true;
  }
  const previous = new Set(before.controls.map((c) => c.selector));
  return after.controls.every((c) => previous.has(c.selector));
}

function hasScrollTarget(screen: Screen, {direction, untilLabel}: ScrollRequest) {
  const horizontal = direction === 'left' || direction === 'right';
  return screen.controls.some((c) => c.row[1] === untilLabel && !(horizontal && c.webViewEdgeSliver));
}

function hasActionLabel(screen: Screen, label: string) {
  return screen.staticText?.has(label) || screen.controls.some((c) => c.row[1] === label && !c.webViewEdgeSliver);
}

async function readObservation(
  device: AgentDriver,
  scroll: (ScrollRequest & {anchor?: Control}) | undefined,
  checkScope: () => Promise<void>,
  progress: {stage: string},
  {beforeTap, untilLabel}: {beforeTap?: Snapshot; untilLabel?: string},
  inputRefs = false,
  projection?: AndroidSnapshotAttributes,
) {
  const {driver, xcuitest, uiautomator2} = device;
  const excludedAttributes = xcuitest ? wdaSourceExclusions(inputRefs) : undefined;
  // Keep source comparisons local to one targeted scroll. Identical rows alone
  // can hide movement through lists with repeated labels.
  let lastRead: {source: unknown; screen: Screen} | undefined;
  let unchanged = 0;
  const readScreen = async (): Promise<Screen> => {
    if (device.desktop) {
      return device.desktop.read();
    }
    const source = xcuitest
      ? await adapterFor(driver).execute('mobile: source', {format: 'json', excludedAttributes})
      : await adapterFor(driver).getPageSource();
    if (lastRead && isDeepStrictEqual(source, lastRead.source)) {
      unchanged++;
      return lastRead.screen;
    }
    const staticText = new Set<string>();
    const controls = xcuitest
      ? controlsFromWda(source, staticText, inputRefs)
      : controlsFromXml(source, staticText, projection);
    const screen = {controls, staticText};
    if (scroll?.untilLabel) {
      unchanged = 0;
      lastRead = {source, screen};
    }
    return screen;
  };
  // A targeted scroll first checks the live screen: the app may have moved since the base.
  let screen: Screen = scroll && !scroll.untilLabel ? {controls: []} : await readScreen();
  // An explicit destination replaces the UiAutomator2 tap heuristic. Only retry reads.
  if (untilLabel) {
    for (const wait of [180, 360]) {
      if (hasActionLabel(screen, untilLabel)) {
        break;
      }
      await delay(wait);
      await checkScope();
      screen = await readScreen();
    }
  } else if (beforeTap && mayBeTransitioning(beforeTap, screen)) {
    await delay(180);
    await checkScope();
    screen = await readScreen();
  }
  let scrolls = 0;
  let gesture: string | undefined;
  if (scroll) {
    // The original card can leave the viewport after the first swipe.
    let swipe: Awaited<ReturnType<typeof prepareHorizontalSwipe>> | undefined;
    const limit = scroll.untilLabel ? 4 : 1;
    while (scrolls < limit && unchanged < 2 && !hasScrollTarget(screen, scroll)) {
      await checkScope();
      if (scroll.anchor && !swipe && (scroll.direction === 'left' || scroll.direction === 'right')) {
        swipe = await prepareHorizontalSwipe(device, scroll.anchor, scroll.direction, scroll.nestedSwipe);
        if (scroll.includeGesture) {
          gesture = swipe.describe();
        }
        await checkScope();
      }
      progress.stage = `Scroll outcome unknown after ${scrolls} confirmed scrolls`;
      if (swipe) {
        await swipe.perform();
        await delay(300);
      } else if (xcuitest) {
        // XCTest's mobile: scroll can hold a row long enough to activate its long-press recognizer.
        const direction = FLIPPED_DIRECTION[scroll.direction];
        await adapterFor(driver).execute('mobile: swipe', {direction});
      } else {
        await performScreenScroll(driver, {
          direction: scroll.direction,
          distance: 1,
          settleAfterRelease: uiautomator2,
        });
      }
      scrolls++;
      progress.stage = `Scroll completed (${scrolls}), observation failed`;
      screen = await readScreen();
    }
  }
  return {screen, scrolls, gesture};
}
