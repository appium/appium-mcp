import {randomBytes} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';

import {z} from 'zod';

import {adapterFor} from '../drivers/adapter.js';
import type {AppiumMcpCore, AppiumMcpPlugin, McpRegistry, ToolCallContext} from '../plugin.js';
import {isAndroidUiautomator2DriverSession, isXCUITestDriverSession, type SessionInfo} from '../session-store.js';
import {errorResult, noActiveDriverSessionResult, textResult, toolErrorMessage} from '../tools/tool-response.js';
import {readBooleanEnv} from '../utils/env.js';
import {stringifyToolJson} from '../utils/secret-masking.js';
import {
  actionStep,
  describeRefGestures,
  editsText,
  shortHoldMs,
  performRefActions,
  UnresolvedRefError,
  validateActionRefs,
  type AgentDriver,
} from './agent-action.js';
import type {AuthoringHistory} from './authoring-history.js';
import {desktopObservation} from './desktop.js';
import {enterIosText, IosTextEntryError, type TextEntry} from './ios-text.js';
import {defaultWatchMs, watch} from './label-watch.js';
import {screenText, snapshotResponse, type Screen, type Snapshot, type SnapshotFields} from './observation.js';
import {
  possibleNavigation,
  readObservation,
  readRecoveryScreen,
  scrollOptions,
  locatorMode,
  validateScroll,
  type Observation,
  type ScrollRequest,
} from './screen-reader.js';
import {
  androidAttributeNames,
  displayIdPattern,
  iosDisplayIdPattern,
  maxDisplayIdLength,
  SnapshotProjection,
  locatorFields,
  targetLocator,
  controlsFromXml,
  type Control,
} from './snapshot.js';
import {ActionCapture, checkLocator, nativePlatform, type VerifiedTarget, type ActionRecorder} from './tap-locator.js';
import {WebviewTimeline} from './webview-timeline.js';

const scope = {sessionId: z.string().optional()};
const snapshotScope = {...scope, snapshot: z.string()};
const locatorLabel = z.string().min(1).max(96);
const labelQueries = [locatorLabel, z.array(locatorLabel).min(1).max(8)] as const;
export const locatorQuery = z
  .union(labelQueries)
  .optional()
  .describe('Exact label → target, 1–8 labels → ordered targets. Check uniqueness.');
const previousLocator = z.strictObject({
  strategy: z.enum(['id', 'accessibility id', 'xpath']),
  selector: z.string().min(1).max(512),
});
const scopedLocator = z.strictObject({label: locatorLabel, role: locatorLabel, title: locatorLabel.optional()});
const changedFrom = z.string().min(1).max(96).optional();
const snapshotArgs = z.strictObject({
  ...scope,
  watch,
  since: z.string().optional().describe('Latest snapshot ID for a diff. Reuse on named reads to avoid repeated rows.'),
  untilLabel: z
    .string()
    .min(1)
    .optional()
    .describe(
      'After actions return targetReached: false, pass the same row or status label. Recheck once after 2.5s if absent. No WebView.',
    ),
  locatorFor: z
    .union([...labelQueries, scopedLocator])
    .optional()
    .describe(
      'Exact label → target, 1–8 labels → targets. For duplicates use {label, role, title?}. This verifies the native ID automatically. Use the iOS container label/name or Android android:id/title as title.',
    ),
  compareLocator: previousLocator
    .optional()
    .describe(
      'For repairs, compare the old selector with locatorFor and verifyLocator (automatic for scoped objects). Check previousMatch, unique and sameElement. Use the returned locator unchanged.',
    ),
  verifyLocator: locatorMode.describe(
    'One string label: true checks the label, identifier checks the native ID. On tap set includeLocator to the same value. For a scoped object omit verifyLocator and tap with includeLocator:"verified".',
  ),
  webview: z
    .enum(['start', 'mark', 'diff'])
    .optional()
    .describe(
      'WebView: start before action, mark on failure, diff for live state + changes. Fetch source only for missing details.',
    ),
  includeText: z
    .boolean()
    .or(z.literal('displayIds'))
    .or(
      z.strictObject({
        resourceId: z.string().max(maxDisplayIdLength).regex(displayIdPattern),
        changedFrom,
      }),
    )
    .or(z.strictObject({accessibilityId: z.string().max(maxDisplayIdLength).regex(iosDisplayIdPattern), changedFrom}))
    .optional()
    .describe(
      'For a result or changing value use "displayIds" first, then read {resourceId} on Android or {accessibilityId} on iOS. Repeat the same ID for live values. For a stable change after a tap add changedFrom with the prior text. Empty text means unverified. True returns up to three unbound status labels.',
    ),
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
  watch,
  verifyLocator: locatorMode.describe('On watch.until success check by label (true) or identifier.'),
  steps: z.array(actionStep).min(1).max(8),
  untilLabel: z
    .string()
    .min(1)
    .optional()
    .describe(
      'After the batch, check for this exact row or status label. Re-read at most twice without replaying steps.',
    ),
  includeLocator: locatorMode
    .unwrap()
    .or(z.literal('verified'))
    .optional()
    .describe(
      'For tapLocators match verifyLocator (true for label, identifier for ID). Only scoped objects support verified, which rechecks one tap before dispatch. editLocators use ID or opt-in iOS placeholder. Recording hides selectors.',
    ),
  includeGesture: z
    .boolean()
    .optional()
    .describe('Include reusable gesture descriptions by action name for drag, long_press, double_tap and pinch_zoom.'),
});
const scrollArgs = z.object({...snapshotScope, ...scrollOptions.shape});
const sequenceArgs = z.strictObject({
  ...scope,
  labels: z.array(z.string().trim().min(1).max(160)).min(1).max(8),
  untilLabel: z.string().trim().min(1).max(96).optional(),
});

type ObservationRequest = Omit<z.infer<typeof snapshotArgs>, 'sessionId' | 'since' | 'locatorFor'> &
  Partial<Omit<z.infer<typeof actionsArgs>, 'sessionId' | 'snapshot'>> & {
    locatorFor?: z.infer<typeof locatorQuery>;
    scope?: z.infer<typeof scopedLocator>;
    labels?: string[];
    entry?: TextEntry;
    base?: string;
    scroll?: ScrollRequest;
    report?: {
      refs?: number[];
      projection?: SnapshotProjection;
      render: (before: Snapshot, after: Screen, session: SessionInfo) => string;
    };
  };

type NavigationEvent =
  | {type: 'read'; screen: Screen}
  | {type: 'unresolved'; selector: string}
  | {type: 'reset' | 'missed'};

// Clients can switch from ref actions to built-ins without starting another session.
// Invalidate before dispatch because even a failed command may have changed the UI.
function changesScreen(tool: string, {action, settings}: ToolCallContext['args']) {
  switch (tool) {
    case 'appium_session_management':
      return action === 'reuse';
    case 'appium_driver_settings':
      // Changing the source hierarchy can make an unchanged label appear or disappear.
      // Check the keys before dispatch, even when switching compression off.
      return (
        action === 'update' &&
        typeof settings === 'object' &&
        settings !== null &&
        (Object.hasOwn(settings, 'ignoreUnimportantViews') || Object.hasOwn(settings, 'snapshotMaxDepth'))
      );
    case 'appium_context':
      return action === 'switch';
    case 'appium_alert':
      return action === 'accept' || action === 'dismiss';
    case 'appium_mobile_keyboard':
      return action === 'hide';
    case 'appium_orientation':
      return action === 'set';
    case 'appium_mobile_permissions':
      return action === 'update' || action === 'reset';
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

function validateObservation(
  {webview, base, report, scroll, locatorFor, untilLabel, watch, includeText, steps = []}: ObservationRequest,
  previous: Snapshot | undefined,
  anchor: Control | undefined,
) {
  const controls = previous?.controls ?? [];
  if (watch && (untilLabel || webview)) {
    return 'Use watch without untilLabel or a WebView timeline.';
  }
  const display = typeof includeText === 'object' ? includeText : undefined;
  if (webview && (display || includeText === 'displayIds')) {
    return 'A display read requires a native snapshot.';
  }
  if ((includeText === 'displayIds' || display?.changedFrom) && (watch || untilLabel)) {
    return 'Use display discovery and change checks without watch or untilLabel.';
  }
  if (webview) {
    if (untilLabel !== undefined) {
      return 'WebView timelines do not support untilLabel.';
    }
    if (locatorFor !== undefined) {
      return 'WebView timeline rows do not have actionable refs.';
    }
    if (base !== undefined) {
      return 'Use since only with native snapshots.';
    }
    return;
  }
  if (base !== undefined && previous?.id !== base) {
    return 'Stale snapshot. Request a full snapshot.';
  }
  if (report?.refs?.some((ref) => !controls[ref])) {
    return 'Unknown pre-operation ref. Check the baseline rows.';
  }
  return (scroll && validateScroll(scroll, anchor)) ?? validateActionRefs(steps, controls);
}

export class AgentUiPlugin implements AppiumMcpPlugin {
  protected authoring?: WeakMap<SessionInfo, AuthoringHistory>;
  protected inputRefs = false;
  private readonly refLongPressMs = readBooleanEnv('APPIUM_MCP_EXPERIMENTAL_SHORT_HOLD', false)
    ? shortHoldMs
    : undefined;
  readonly name = 'experimental-agent-ui';
  readonly version = '0.1.0';
  // The host may opt into expanding discovery after a failed navigation attempt.
  onNavigation?: (session: SessionInfo, event: NavigationEvent) => void;
  protected activeRecorder(_session: SessionInfo): ActionRecorder | undefined {
    return undefined;
  }
  private readonly proofs = new WeakMap<Control, VerifiedTarget>();
  private readonly snapshots = new WeakMap<SessionInfo, Snapshot>();
  private timeline = new WebviewTimeline();
  private readonly busy = new WeakSet<SessionInfo>();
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
    if (changesScreen(toolName, args)) {
      const entry = session.getSessionInfo(typeof args.sessionId === 'string' ? args.sessionId : undefined);
      if (entry) {
        this.activeRecorder(entry)?.invalidate();
        this.authoring?.get(entry)?.stop('interrupted');
        this.onNavigation?.(entry, {type: 'reset'});
        this.snapshots.delete(entry);
        // Permission changes can restart the app without changing the session ID.
        if (
          toolName === 'appium_session_management' ||
          toolName === 'appium_context' ||
          toolName === 'appium_app_lifecycle' ||
          toolName === 'appium_mobile_permissions'
        ) {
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
      name: 'appium_agent_tap_sequence',
      description:
        'Native UiAutomator2 with appPackage: use this single call for a known ordered path across screens. No initial snapshot needed. Pass labels in order (exact or title before newline or comma-space) and untilLabel for final evidence. Each tap uses fresh unique controls. On stop inspect rows, skip completed taps. Verify final rows and text or matchedLabel, not just the count.',
      parameters: sequenceArgs,
      annotations: {readOnlyHint: false, idempotentHint: false},
      execute: async (args) => {
        const {sessionId, ...options} = sequenceArgs.parse(args);
        return this.observe(core, sessionId, {...options, includeText: true});
      },
    });
    registry.addTool({
      name: 'appium_agent_snapshot',
      description:
        '[role,label,checked?] rows. Ref = zero-based index. tvOS focused = current ref or null. Replace rows or verify base, resize to length and apply [ref,row] updates.' +
        ' To compare values over time, discover includeText:"displayIds" and re-read the same ID. Unbound labels cannot establish identity.' +
        ' WebView diff: apply changes to initial rows. Replaced = new element ID.',
      parameters: snapshotArgs,
      annotations: {readOnlyHint: true},
      execute: async (args) => {
        const {sessionId, since: base, locatorFor, ...options} = snapshotArgs.parse(args);
        if (typeof locatorFor === 'object' && !Array.isArray(locatorFor)) {
          if (options.verifyLocator !== undefined && options.verifyLocator !== 'identifier') {
            return errorResult('Scoped targets require identifier verification.');
          }
          return this.observe(core, sessionId, {
            ...options,
            base,
            locatorFor: locatorFor.label,
            scope: locatorFor,
            verifyLocator: 'identifier',
          });
        }
        return this.observe(core, sessionId, {...options, base, locatorFor});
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
    request: ObservationRequest,
  ) {
    const session = core.getSessionInfo(sessionId);
    if (!session || session.isDeletingSession) {
      return noActiveDriverSessionResult(sessionId);
    }
    if (this.isObserving(session)) {
      return errorResult('Session busy. Wait for the pending operation.');
    }
    if (request.compareLocator && !request.verifyLocator) {
      return errorResult('Use compareLocator with a scoped locatorFor object or verifyLocator.');
    }
    if (request.steps && request.verifyLocator && !request.watch?.until) {
      return errorResult('Use verifyLocator with a watch condition.');
    }
    if (
      request.verifyLocator &&
      ((!request.steps && typeof request.locatorFor !== 'string') || this.activeRecorder(session))
    ) {
      return errorResult('Verify one locatorFor label outside recording.');
    }
    const previous = this.snapshots.get(session);
    const anchorRef = request.scroll?.anchorRef;
    const anchor = anchorRef === undefined ? undefined : previous?.controls[anchorRef];
    const problem = validateObservation(request, previous, anchor);
    if (
      request.scroll ||
      request.entry ||
      request.labels ||
      request.steps?.some(editsText) ||
      (problem && request.steps)
    ) {
      this.activeRecorder(session)?.invalidate();
    }
    if (problem) {
      return errorResult(problem);
    }

    return this.withObservation(core, session, async (isCurrent) => {
      if (request.webview) {
        const result = await this.timeline.capture(session, request.webview, isCurrent);
        return textResult(stringifyToolJson(result));
      }
      return await this.observeScreen(session, request, previous, anchor, isCurrent);
    });
  }

  /** Reserve the session and invalidate old refs before native work or a timeline read. */
  protected async withObservation<T>(
    core: Pick<AppiumMcpCore, 'getSessionInfo'>,
    session: SessionInfo,
    run: (isCurrent: () => boolean) => Promise<T>,
  ) {
    const epoch = this.currentEpoch(session);
    const isCurrent = () =>
      core.getSessionInfo(session.sessionId) === session &&
      !session.isDeletingSession &&
      this.currentEpoch(session) === epoch;
    this.busy.add(session);
    this.snapshots.delete(session);
    try {
      return await run(isCurrent);
    } catch (err) {
      return errorResult(toolErrorMessage(err));
    } finally {
      this.busy.delete(session);
    }
  }

  private async observeScreen(
    session: SessionInfo,
    request: ObservationRequest,
    previous: Snapshot | undefined,
    anchor: Control | undefined,
    isCurrent: () => boolean,
  ) {
    const {entry, base, steps = [], scroll, report, untilLabel, attributes} = request;
    const observer = this.onNavigation;
    // A host can change mode while a driver command is pending.
    const notify = (event: NavigationEvent) => {
      if (observer === this.onNavigation) {
        observer?.(session, event);
      }
    };
    const baseline = base ? previous : undefined;
    const scope = observationScope(session, baseline?.windowHandle, isCurrent);
    const {desktop, checkScope} = scope;
    const publish = (screen: Screen, diffBase: Snapshot | undefined, fields: SnapshotFields) => {
      const id = randomBytes(9).toString('base64url');
      const result = snapshotResponse(id, screen.controls, diffBase, {...fields, focused: screen.focused});
      this.snapshots.set(session, {id, windowHandle: scope.windowHandle, ...screen});
      return result;
    };
    let evidence: ReturnType<ActionCapture['finish']> = {};
    const history = this.authoring?.get(session);
    if (request.labels || entry) {
      history?.stop('interrupted');
    }
    const progress: ActionProgress = {completed: 0, stage: 'No action dispatched'};
    try {
      if (desktop && (entry || scroll || steps.some((step) => step.action !== 'tap'))) {
        throw new Error('Desktop observations support tap steps only');
      }
      await checkScope();
      const device = observationDevice(session, desktop);
      if (request.verifyLocator && !nativePlatform(device)) {
        return errorResult('Locator verification requires native iOS or Android.');
      }
      if (request.labels) {
        notify({type: 'reset'});
        const stopped = await runLabelPath(device, request.labels, checkScope, progress);
        if (stopped) {
          await checkScope();
          return textResult(
            publish(stopped.screen, undefined, {
              completed: progress.completed,
              stopped: stopped.reason,
              ...screenText(stopped.screen),
            }),
          );
        }
      }
      const readback = entry ? await enterIosText(device, entry, checkScope, progress) : undefined;
      if (entry) {
        progress.stage = 'Text sent, observation failed';
      }
      if (steps.length) {
        const recorder = this.activeRecorder(session);
        let proof: VerifiedTarget | undefined;
        if (request.includeLocator === 'verified') {
          const [step] = steps;
          if (!recorder && steps.length === 1 && step.action === 'tap' && previous) {
            proof = this.proofs.get(previous.controls[step.ref]);
          }
          if (!proof) {
            return errorResult('Use one verified scoped tap outside recording.');
          }
        }
        const capture =
          request.includeLocator || recorder
            ? new ActionCapture(
                device,
                async () => {
                  const {screen} = await readObservation(device, checkScope, progress, {inputRefs: this.inputRefs});
                  return screen.controls;
                },
                recorder,
                {proof, gestures: request.includeGesture, identifier: request.includeLocator === 'identifier'},
              )
            : undefined;
        try {
          await performRefActions(
            device,
            steps,
            previous?.controls ?? [],
            checkScope,
            progress,
            this.refLongPressMs,
            capture,
          );
        } finally {
          evidence = capture?.finish(progress.completed) ?? {};
        }
      }
      const display = typeof request.includeText === 'object' ? request.includeText : undefined;
      const readingDisplay = display || request.includeText === 'displayIds';
      let projection = device.uiautomator2 ? report?.projection : undefined;
      if (readingDisplay && nativePlatform(device) === 'ios') {
        const bundleId = device.capabilities?.['appium:bundleId'] ?? device.capabilities?.bundleId;
        if (typeof bundleId !== 'string' || !bundleId || (display && !('accessibilityId' in display))) {
          return errorResult('Use an iOS session with bundleId and read displays by accessibilityId.');
        }
        projection = new SnapshotProjection([], {bundleId, ...display});
      } else if (readingDisplay || (device.uiautomator2 && attributes)) {
        const displayPackage = readingDisplay ? androidPackage(device) : undefined;
        if (display && (!('resourceId' in display) || !display.resourceId.startsWith(displayPackage + ':id/'))) {
          return errorResult('Use a full resource ID from the session app.');
        }
        projection = new SnapshotProjection(attributes ?? [], {displayPackage, ...display});
      }
      const reading = await readObservation(device, checkScope, progress, {
        locatorTitle: request.scope?.title,
        watch: request.watch,
        baseline,
        scroll: scroll && {
          ...scroll,
          anchor,
          includeLocator: this.activeRecorder(session) ? false : scroll.includeLocator,
        },
        beforeTap: progress.beforeTap,
        lastAction: request.labels ? 'tap' : steps.at(-1)?.action,
        untilLabel,
        inputRefs: this.inputRefs,
        projection,
      });
      const {screen} = reading;
      if (report && baseline) {
        await checkScope();
        // Evidence is not an actionable snapshot. Leave old refs invalidated.
        notify({type: 'reset'});
        return textResult(report.render(baseline, screen, session));
      }
      const feedback = feedbackFields(request, reading, baseline, projection);
      const verification = request.verifyLocator
        ? await verifyObservation(device, request, reading, feedback.target, checkScope, this.proofs)
        : undefined;
      // Always validate before publishing, including observations with no locator lookup.
      await checkScope();
      const result = publish(screen, baseline, {
        ...(!base && !entry && !request.labels && !this.activeRecorder(session) && nativePlatform(device)
          ? {locatorHint: locatorHint(screen, request, feedback.target)}
          : {}),
        ...evidence,
        ...(entry ? {readback} : {}),
        ...(steps.length || request.labels ? {completed: progress.completed} : {}),
        ...(request.includeGesture ? {gestures: describeRefGestures(steps, device, this.refLongPressMs)} : {}),
        ...feedback,
        ...verification,
      });
      history?.observe(steps, evidence, scroll, reading);
      notify(navigationEvent(request, reading, projection));
      return textResult(result);
    } catch (err) {
      if (steps.length || scroll) {
        history?.stop('interrupted');
      }
      if (steps.length) {
        this.activeRecorder(session)?.invalidate();
      }
      const lookup = err instanceof UnresolvedRefError ? err : undefined;
      notify(lookup && !progress.completed ? {type: 'unresolved', selector: lookup.selector} : {type: 'reset'});
      const message = failureMessage(err, progress, request.labels?.length ?? steps.length);
      const fallback = () =>
        errorResult(
          `${message} Request a full snapshot.${Object.keys(evidence).length ? ' ' + stringifyToolJson(evidence) : ''}`,
        );
      // Only a lookup after a confirmed step can return fresh refs. Never inspect
      // an edit batch or replay a gesture with an uncertain outcome.
      if (!lookup || !progress.completed || !baseline || steps.some(editsText)) {
        return fallback();
      }
      const screen = await readRecoveryScreen(observationDevice(session, desktop), this.inputRefs, checkScope);
      if (!screen || !isCurrent()) {
        return fallback();
      }
      const fresh = publish(screen, undefined, {...screenText(screen, baseline), ...evidence});
      const hint =
        lookup.reason === 'missing' && possibleNavigation(baseline, screen) ? ' Possible screen transition.' : '';
      return errorResult(`${message}${hint} Use fresh refs, skip confirmed steps. ${fresh}`);
    }
  }
}

interface ActionProgress {
  completed: number;
  stage: string;
  beforeTap?: Screen;
}

const labelReadDelays = [0, 120, 300, 600];

function androidPackage(device: AgentDriver) {
  const pkg = device.capabilities?.['appium:appPackage'] ?? device.capabilities?.appPackage;
  if (!device.uiautomator2 || device.desktop || typeof pkg !== 'string' || !pkg) {
    throw new Error('Requires native UiAutomator2 with appPackage');
  }
  return pkg;
}

async function runLabelPath(
  device: AgentDriver,
  labels: string[],
  checkScope: () => Promise<void>,
  progress: ActionProgress,
) {
  const pkg = androidPackage(device);
  const used = new Set<string>();
  for (const label of labels) {
    const matches = (value: string) => value === label || value.split(/\r?\n|, /u, 1)[0] === label;
    for (const ms of labelReadDelays) {
      if (ms) {
        await delay(ms);
      }
      await checkScope();
      const xml = await adapterFor(device.driver).getPageSource();
      await checkScope();
      const sequence: {pkg: string; blocked?: boolean; candidates: string[]} = {pkg, candidates: []};
      const staticText = new Set<string>();
      const controls = controlsFromXml(xml, staticText, undefined, {sequence, filtered: new Map()});
      const screen = {controls, staticText};
      if (sequence.blocked) {
        return {screen, reason: 'Unexpected package or dialog'};
      }
      const count = sequence.candidates.filter(matches).length;
      if (count > 1) {
        return {screen, reason: 'Ambiguous label'};
      }
      const ref = controls.findIndex((c) => matches(c.origin?.value ?? c.row[1]));
      if (ref < 0) {
        if (ms === labelReadDelays.at(-1)) {
          return {screen, reason: 'No unique enabled match'};
        }
        continue;
      }
      const target = controls[ref];
      if (!target.origin || target.webViewEdgeSliver || used.has(target.selector)) {
        return {screen, reason: 'Unsafe or repeated target'};
      }
      used.add(target.selector);
      progress.beforeTap = screen;
      await performRefActions(device, [{action: 'tap', ref}], controls, checkScope, progress);
      break;
    }
  }
}

async function verifyObservation(
  device: AgentDriver,
  request: ObservationRequest,
  {screen, observation}: Observation,
  target: ReturnType<typeof targetLocator> | undefined,
  checkScope: () => Promise<void>,
  proofs: WeakMap<Control, VerifiedTarget>,
) {
  const condition = request.steps?.length ? request.watch : undefined;
  const observed = observation?.transitions.at(-1)?.[1] ?? null;
  if (condition) {
    const actionable = observed === 'checked' || observed === 'unchecked' || observed === 'actionable';
    target = observation?.targetReached && actionable ? targetLocator(screen.controls, condition.label) : null;
  }
  let verified = null;
  if (target) {
    const {ref} = target;
    const checks = await checkLocator(device, screen.controls[ref], checkScope, {
      identifier: request.verifyLocator === 'identifier',
      previous: request.compareLocator,
      proofs: request.scope ? proofs : undefined,
    });
    verified = {...target, ...checks};
  }
  return condition
    ? {condition: {until: condition.until, ms: condition.ms ?? defaultWatchMs, observed, target: verified}}
    : {target: verified};
}

// Only suggest another read. A hint must never become a ref or a proof.
function locatorHint(
  {controls, evidence}: Screen,
  {scope, locatorFor}: ObservationRequest,
  target: ReturnType<typeof targetLocator> | undefined,
) {
  if (target || Array.isArray(locatorFor)) {
    return;
  }
  if (scope?.title) {
    const matches = controls.filter((c) => c.rowTitle === scope.title && c.row[0] === scope.role);
    const [control] = matches;
    if (
      matches.length === 1 &&
      control.origin &&
      !control.inputKey &&
      control.row[1] !== scope.label &&
      control.row[1].length <= 96
    ) {
      return {
        reason: 'labelMismatch',
        label: control.row[1],
        next: 'If intended, repeat snapshot with this label. Keep role, title and compareLocator. Do not tap yet.',
      };
    }
    return;
  }
  const roles = evidence?.repeatedRoles;
  if (roles?.size && (!locatorFor || evidence?.filtered.get(locatorFor) === 'ambiguous')) {
    return {
      reason: 'omittedDuplicates',
      roles: [...roles],
      next: 'Some repeated controls with label equal to native ID were omitted. Recheck with locatorFor {label, role, title} using the exact iOS container label or Android row title. Use compareLocator for repairs. Never tap by position.',
    };
  }
}

function feedbackFields(
  {includeText, locatorFor, scope}: ObservationRequest,
  {screen, scrolls, gesture, anchorLocator, targetReached, observation}: Observation,
  baseline: Snapshot | undefined,
  projection: SnapshotProjection | undefined,
) {
  // A read can catch delayed feedback. A fresh text-only screen has no refs to explain it.
  const feedback = scrolls !== undefined ? scrolls > 0 : baseline !== undefined || screen.controls.length === 0;
  let status: {text?: string[]; displayIds?: string[]; displayHint?: string} = {};
  if (includeText === 'displayIds') {
    status.displayIds = projection?.displayIds;
  } else if (typeof includeText === 'object') {
    status.text = projection?.requestedText ? [projection.requestedText] : [];
    if (includeText.changedFrom && !status.text.length) {
      status.displayHint =
        'Change unknown. Retry only the read with the original baseline. Do not reuse stale text, repeat the action or infer a test fix.';
    }
  } else if (feedback || includeText) {
    status = screenText(screen, includeText ? undefined : baseline);
  }
  return {
    scrolls,
    gesture,
    anchorLocator,
    ...(observation ?? {targetReached}),
    ...(targetReached && screen.matchedLabel ? {matchedLabel: screen.matchedLabel} : {}),
    ...status,
    ...locatorFields(locatorFor, (label) => targetLocator(screen.controls, label, scope)),
    ...projection?.project(screen.controls, status.text),
  };
}

function navigationEvent(
  {scroll, entry, steps, base, includeText, locatorFor, untilLabel}: ObservationRequest,
  {screen, observation, targetReached}: Observation,
  projection: SnapshotProjection | undefined,
): NavigationEvent {
  if (scroll && targetReached === false) {
    return {type: 'missed'};
  }
  const targeted = base || includeText || projection || locatorFor || untilLabel || observation;
  return entry || steps?.length || scroll || targeted ? {type: 'reset'} : {type: 'read', screen};
}

function failureMessage(err: unknown, {completed, stage}: {completed: number; stage: string}, count: number) {
  const prefix = count ? `Confirmed ${completed}/${count} actions. ` : '';
  const reason = err instanceof IosTextEntryError ? `[${err.code}] ${err.message}` : toolErrorMessage(err);
  return `${prefix}${stage}. ${reason}.`;
}

/** Check the live context and session generation before dispatch. */
export function observationScope(session: SessionInfo, windowHandle: string | undefined, isCurrent: () => boolean) {
  const desktop = desktopObservation(session);
  const checkScope = async () => {
    if (desktop) {
      const current = await desktop.window();
      windowHandle ??= current;
      if (windowHandle !== current) {
        throw new Error('Desktop window changed');
      }
    }
    if ((!desktop && (await adapterFor(session.driver).getCurrentContext()) !== 'NATIVE_APP') || !isCurrent()) {
      throw new Error('Session, screen or native context changed');
    }
  };
  return {
    desktop,
    checkScope,
    get windowHandle() {
      return windowHandle;
    },
  };
}

/** Describe native driver support for observation and replay. */
export function observationDevice({driver, metadata}: SessionInfo, desktop: AgentDriver['desktop']): AgentDriver {
  const automation = metadata.automationName?.toLowerCase();
  return {
    desktop,
    driver,
    capabilities: metadata.capabilities,
    xcuitest: isXCUITestDriverSession(driver) || automation === 'xcuitest',
    uiautomator2: isAndroidUiautomator2DriverSession(driver) || automation === 'uiautomator2',
  };
}
