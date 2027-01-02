import {adapterFor} from '../drivers/adapter.js';
import {xpathLiteral} from '../locators/locator-generation.js';
import {readWebElementId} from '../tools/tool-response.js';
import {refResolver, type AgentDriver, type Binding, type NativeAction} from './agent-action.js';
import {labelLocator, iosLayoutStep, type Control} from './snapshot.js';

/** Restrict capture to supported native platforms. */
export function nativePlatform(device: AgentDriver) {
  if (device.desktop || String(device.capabilities?.platformName).toLowerCase() === 'tvos') {
    return;
  }
  if (device.xcuitest) {
    return 'ios';
  }
  if (device.uiautomator2) {
    return 'android';
  }
}

function usableIdentifier(value: string | undefined): value is string {
  return !!value?.trim() && value.length <= 96 && !/[\p{Cc}\p{Cs}]/u.test(value);
}

// A SwiftUI Button and its StaticText can share a label.
function iosPredicate(type: string, attribute: 'name' | 'label', value: string) {
  const selector = `type == "${type}" AND ${attribute} == ${JSON.stringify(value)}`;
  return {strategy: '-ios predicate string', selector};
}

function androidRow(type: string, identity: string, title?: string) {
  const within = title
    ? ` and count(.//*[@resource-id="android:id/title"])=1 and .//*[@class="android.widget.TextView" and @displayed="true" and @resource-id="android:id/title" and @text=${xpathLiteral(title)}]`
    : '';
  return {strategy: 'xpath', selector: `//*[@class=${xpathLiteral(type)} and ${identity}${within}]`};
}

/** Use only the requested attribute. An iOS name may itself be a label. */
function identifierLocator(device: AgentDriver, control: Control, scoped = false) {
  const {nativeIdentifier: selector, identifierSource} = control;
  if (!usableIdentifier(selector) || control.inputKey) {
    return null;
  }
  const platform = nativePlatform(device);
  const type = control.nativeClass;
  if (platform === 'android' && identifierSource === 'resource-id') {
    if (!scoped) {
      return {strategy: 'id', selector};
    }
    if (!usableIdentifier(type)) {
      return null;
    }
    const title = control.rowTitle;
    if (title !== undefined && !usableIdentifier(title)) {
      return null;
    }
    return androidRow(type, `@resource-id=${xpathLiteral(selector)}`, title);
  }
  if (platform === 'ios' && identifierSource === 'name') {
    if (!scoped) {
      return {strategy: 'accessibility id', selector};
    }
    if (!usableIdentifier(type) || !/^XCUIElementType[A-Za-z]+$/u.test(type)) {
      return null;
    }
    if (control.iosScope) {
      const {id, wrappers, type: container} = control.iosScope;
      const path = `/${iosLayoutStep}`.repeat(wrappers);
      if (!usableIdentifier(id)) {
        return null;
      }
      return {
        strategy: 'xpath',
        selector: `//${container}[@name=${xpathLiteral(id)}]${path}/${type}[@name=${xpathLiteral(selector)}]`,
      };
    }
    return iosPredicate(type, 'name', selector);
  }
  return null;
}

/** Build a reusable candidate from the original non-editable control. */
export function actionTarget(device: AgentDriver, control: Control, recording = false) {
  const platform = nativePlatform(device);
  const origin = control.origin;
  if (!platform || !origin) {
    return;
  }
  const {source, value} = origin;
  if (recording && (control.inputKey || /^\p{Nd}+$/u.test(value.trim()))) {
    return;
  }
  const [role, display, checked] = control.row;
  const identity = {role, source, value, identifier: control.nativeIdentifier, display, checked};
  if (
    !recording &&
    platform === 'android' &&
    source === 'caption' &&
    control.nativeClass &&
    !control.nativeIdentifier &&
    usableIdentifier(value) &&
    !control.inputKey
  ) {
    return {...identity, locator: androidRow(control.nativeClass, '@clickable="true"', value)};
  }
  const locator = labelLocator(control);
  if (!locator) {
    return;
  }
  if (platform === 'ios') {
    if (!/^[A-Za-z]+$/u.test(role) || (source !== 'label' && source !== 'name')) {
      return;
    }
    return {...identity, locator: iosPredicate(`XCUIElementType${role}`, source, value)};
  }
  if (!['text', 'content-desc', 'resource-id', 'hint'].includes(source)) {
    return;
  }
  return {...identity, locator};
}

/** A live locator candidate before verification. */
export type ActionTarget = NonNullable<ReturnType<typeof actionTarget>>;
/** Lookup evidence for one resolved target. Null checks are unknown. */
export interface LocatorEvidence {
  locator: ActionTarget['locator'] | null;
  unique: boolean | null;
  sameElement: boolean | null;
}

// A unique result without an element ID cannot establish identity.
const matchEvidence = {
  missing: {unique: false, sameElement: null},
  ambiguous: {unique: false, sameElement: null},
  same: {unique: true, sameElement: true},
  different: {unique: true, sameElement: false},
  unidentified: {unique: true, sameElement: null},
  unknown: {unique: null, sameElement: null},
} as const;
type Match = keyof typeof matchEvidence;

/** Compare one lookup with an existing binding without returning IDs or driver errors. */
async function compareTarget(
  device: AgentDriver,
  locator: LocatorEvidence['locator'],
  id: string | undefined,
): Promise<Match> {
  if (!locator || !id) {
    return 'unknown';
  }
  try {
    const matches = await adapterFor(device.driver).findElements(locator.strategy, locator.selector);
    if (!Array.isArray(matches)) {
      return 'unknown';
    }
    if (!matches.length) {
      return 'missing';
    }
    if (matches.length !== 1) {
      return 'ambiguous';
    }
    const found = readWebElementId(matches[0]);
    if (!found) {
      return 'unidentified';
    }
    return found === id ? 'same' : 'different';
  } catch {
    return 'unknown';
  }
}

export async function verifyTarget(
  device: AgentDriver,
  locator: LocatorEvidence['locator'],
  id: string | undefined,
): Promise<LocatorEvidence> {
  return {locator, ...matchEvidence[await compareTarget(device, locator, id)]};
}

/** Use the same candidate policy for observed targets and scroll anchors. */
type LocatorMode = true | 'identifier' | 'scoped';

export function controlLocator(device: AgentDriver, control: Control, mode: LocatorMode) {
  return mode !== true
    ? identifierLocator(device, control, mode === 'scoped')
    : (actionTarget(device, control)?.locator ?? null);
}

/** Private proof tied to the exact control from one live snapshot. */
export interface VerifiedTarget {
  id: string;
  locator: NonNullable<LocatorEvidence['locator']>;
}

/** Compare both selectors with the same fresh binding. */
export async function checkLocator(
  device: AgentDriver,
  control: Control,
  checkScope: () => Promise<void>,
  {
    mode,
    previous,
    proofs,
  }: {
    mode: LocatorMode;
    previous?: NonNullable<LocatorEvidence['locator']>;
    proofs: WeakMap<Control, VerifiedTarget>;
  },
) {
  const locator = controlLocator(device, control, mode);
  let id: string | undefined;
  if (locator || previous) {
    await checkScope();
    try {
      id = await refResolver(device.driver)(control);
    } catch {
      // A missing or stale binding cannot prove identity. Keep the fresh rows.
    }
    await checkScope();
  }
  const match = await compareTarget(device, locator, id);
  const checks = {locator, ...matchEvidence[match]};
  if (match === 'same' && id && locator) {
    proofs.set(control, {id, locator});
  }
  if (!previous) {
    return checks;
  }
  if (previous.strategy === locator?.strategy && previous.selector === locator.selector) {
    return {...checks, previousMatch: match};
  }
  if (locator && id) {
    await checkScope();
  }
  return {...checks, previousMatch: await compareTarget(device, previous, id)};
}

/** Verify both endpoints against one screen, in dispatch order. */
export async function inspectAction(
  device: AgentDriver,
  action: NativeAction<Binding>,
  step: number,
  mode: 'record' | 'identifier' | 'label' | VerifiedTarget,
  refreshed?: Control[],
) {
  const inspect = async ({control, id}: Binding) => {
    if (mode === 'identifier') {
      const checks = await verifyTarget(device, identifierLocator(device, control), id);
      return {evidence: {step, ...checks}, target: undefined};
    }
    if (typeof mode === 'object') {
      if (id !== mode.id || (await compareTarget(device, mode.locator, id)) !== 'same') {
        throw new Error('Verified target changed. Request a new snapshot.');
      }
      return {evidence: {step, locator: mode.locator, ...matchEvidence.same}, target: undefined};
    }
    let target = actionTarget(device, control, mode === 'record');
    if (refreshed && target) {
      const original = target;
      const matches = refreshed.filter(
        ({row, origin, nativeIdentifier}) =>
          row[0] === original.role &&
          origin?.source === original.source &&
          origin.value === original.value &&
          nativeIdentifier === original.identifier,
      );
      target = matches.length === 1 ? actionTarget(device, matches[0], true) : undefined;
    }
    const evidence = {step, ...(await verifyTarget(device, target?.locator ?? null, id))};
    return {evidence, target: evidence.sameElement ? target : undefined};
  };
  const {target, evidence} = await inspect(action.target);
  let destinationEvidence: typeof evidence | undefined;
  let verified: NativeAction<ActionTarget> | undefined;
  if (action.action === 'drag') {
    const destination = await inspect(action.destination);
    destinationEvidence = destination.evidence;
    if (target && destination.target) {
      verified = {action: 'drag', target, destination: destination.target};
    }
  } else if (target) {
    verified = {...action, target};
  }
  return {step, action: action.action, evidence, destinationEvidence, verified};
}

/** Accept only confirmed actions in the current session. */
export interface ActionRecorder {
  readonly failed: boolean;
  append(action: NativeAction<ActionTarget>): void;
  invalidate(): void;
}

function editLocator(platform: 'android' | 'ios', target: Control['editTarget'], identifier = false) {
  if (!target || !usableIdentifier(target.value)) {
    return null;
  }
  const {source, value} = target;
  if (platform === 'android') {
    return source === 'resource-id' ? {strategy: 'id', selector: value} : null;
  }
  if (identifier) {
    return source === 'rawIdentifier' ? {strategy: 'accessibility id', selector: value} : null;
  }
  return source === 'placeholderValue'
    ? {strategy: 'xpath', selector: `//*[@placeholderValue=${xpathLiteral(value)}]`}
    : null;
}

/** Keep evidence pending until the corresponding dispatch is acknowledged. */
export class ActionCapture {
  private readonly edits: (LocatorEvidence & {step: number; action: 'clear' | 'type'})[] = [];
  private readonly pending: Awaited<ReturnType<typeof inspectAction>>[] = [];
  constructor(
    private readonly device: AgentDriver,
    private readonly readControls: () => Promise<Control[]>,
    private readonly recorder?: ActionRecorder,
    private readonly options: {gestures?: boolean; identifier?: boolean; proof?: VerifiedTarget} = {},
  ) {}
  inspect = async (action: NativeAction<Binding>, step: number) => {
    if (!this.recorder && !this.options.gestures && action.action !== 'tap') {
      return;
    }
    // Never fall back to stale state when the refresh fails.
    let refreshed: Control[] | undefined;
    if (this.recorder?.failed) {
      refreshed = [];
    } else if (this.recorder && step > 0) {
      refreshed = await this.readControls().catch(() => []);
    }
    const candidateMode = this.options.identifier ? 'identifier' : 'label';
    const mode = this.options.proof ?? (this.recorder ? 'record' : candidateMode);
    this.pending.push(await inspectAction(this.device, action, step, mode, refreshed));
  };
  // Keep the callback independent of both the text argument and the previous row.
  inspectEdit = async (action: 'clear' | 'type', step: number, target: Control['editTarget'], id: string) => {
    const platform = nativePlatform(this.device);
    if (this.recorder || !platform || (platform === 'android' && !this.options.identifier)) {
      return;
    }
    const locator = editLocator(platform, target, this.options.identifier);
    this.edits.push({action, step, ...(await verifyTarget(this.device, locator, id))});
  };
  finish(completed: number) {
    const editLocators = this.edits.filter(({step}) => step < completed);
    const tapLocators: (LocatorEvidence & {step: number})[] = [];
    const gestureLocators = [];
    for (const {step, action, evidence, destinationEvidence, verified} of this.pending) {
      if (step >= completed) {
        break;
      }
      if (action === 'tap') {
        tapLocators.push(this.recorder ? {...evidence, locator: null} : evidence);
      } else if (this.options.gestures && !this.recorder) {
        gestureLocators.push({action, endpoint: 'target', ...evidence});
        if (destinationEvidence) {
          gestureLocators.push({action, endpoint: 'destination', ...destinationEvidence});
        }
      }
      if (verified) {
        this.recorder?.append(verified);
      } else {
        this.recorder?.invalidate();
      }
    }
    return {
      ...(editLocators.length ? {editLocators} : {}),
      ...(tapLocators.length ? {tapLocators} : {}),
      ...(gestureLocators.length ? {gestureLocators} : {}),
    };
  }
}
