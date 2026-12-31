import {adapterFor} from '../drivers/adapter.js';
import {readWebElementId} from '../tools/tool-response.js';
import type {AgentDriver} from './agent-action.js';
import {controlTarget, type Control} from './snapshot.js';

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

/** Build a reusable candidate from the original non-editable control. */
export function tapTarget(device: AgentDriver, control: Control, ref: number, recording = false) {
  const platform = nativePlatform(device);
  const target = controlTarget(control, ref);
  const origin = control.origin;
  if (!platform || !target?.locator || !origin) {
    return;
  }
  const {source, value} = origin;
  if (recording && (control.inputKey || /^\p{Nd}+$/u.test(value.trim()))) {
    return;
  }
  const [role, display, checked] = control.row;
  const identity = {role, source, value, identifier: control.nativeIdentifier, display, checked};
  if (platform === 'ios') {
    if (!/^[A-Za-z]+$/u.test(role) || (source !== 'label' && source !== 'name')) {
      return;
    }
    // A SwiftUI Button and its StaticText can share a label.
    const selector = `type == "XCUIElementType${role}" AND ${source} == ${JSON.stringify(value)}`;
    return {...identity, locator: {strategy: '-ios predicate string', selector}};
  }
  if (!['text', 'content-desc', 'resource-id', 'hint'].includes(source)) {
    return;
  }
  return {...identity, locator: target.locator};
}

/** A live locator candidate before verification. */
export type TapTarget = NonNullable<ReturnType<typeof tapTarget>>;
/** Lookup evidence for one completed tap. Null checks are unknown. */
export interface TapEvidence {
  step: number;
  locator: TapTarget['locator'] | null;
  unique: boolean | null;
  sameElement: boolean | null;
}

/** Compare a unique candidate match with the already resolved tap target. */
export async function verifyTap(
  device: AgentDriver,
  step: number,
  target: TapTarget | undefined,
  id: string,
): Promise<TapEvidence> {
  const locator = target?.locator ?? null;
  const unknown = {step, locator, unique: null, sameElement: null};
  if (!locator) {
    return unknown;
  }
  try {
    const matches = await adapterFor(device.driver).findElements(locator.strategy, locator.selector);
    if (!Array.isArray(matches)) {
      return unknown;
    }
    if (matches.length !== 1) {
      return {...unknown, unique: false};
    }
    const found = readWebElementId(matches[0]);
    return {...unknown, unique: true, sameElement: found ? found === id : null};
  } catch {
    // Optional evidence must never trigger a second tap or retain driver errors.
    return unknown;
  }
}

/** Accept only confirmed actions in the current session. */
export interface TapRecorder {
  readonly failed: boolean;
  append(target: TapTarget): void;
  invalidate(): void;
}

/** Keep evidence pending until the corresponding click is acknowledged. */
export class TapCapture {
  private readonly pending: {evidence: TapEvidence; target?: TapTarget}[] = [];
  constructor(
    private readonly device: AgentDriver,
    private readonly readControls: () => Promise<Control[]>,
    private readonly recorder?: TapRecorder,
  ) {}
  inspect = async (control: Control, ref: number, id: string, step: number) => {
    let target = this.recorder?.failed ? undefined : tapTarget(this.device, control, ref, !!this.recorder);
    if (this.recorder && step > 0 && target) {
      target = await this.refresh(target, ref);
    }
    const evidence = await verifyTap(this.device, step, target, id);
    this.pending.push({evidence, target});
  };
  // Earlier taps can change state and row order without changing the resolved element.
  private async refresh(original: TapTarget, ref: number) {
    try {
      const matches = (await this.readControls()).filter(
        ({row, origin, nativeIdentifier}) =>
          row[0] === original.role &&
          origin?.source === original.source &&
          origin.value === original.value &&
          nativeIdentifier === original.identifier,
      );
      return matches.length === 1 ? tapTarget(this.device, matches[0], ref, true) : undefined;
    } catch {
      // Optional evidence failed. Never fall back to the initial state.
      return undefined;
    }
  }
  finish(completed: number) {
    const tapLocators: TapEvidence[] = [];
    for (const {evidence, target} of this.pending) {
      if (evidence.step >= completed) {
        break;
      }
      // A selector may embed an arbitrary app label. Only report the checks while recording.
      tapLocators.push(this.recorder ? {...evidence, locator: null} : evidence);
      if (target && evidence.sameElement) {
        this.recorder?.append(target);
      } else {
        this.recorder?.invalidate();
      }
    }
    return tapLocators;
  }
}
