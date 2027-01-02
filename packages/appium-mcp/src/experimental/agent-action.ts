import type {Rect} from '@appium/types';
import {z} from 'zod';

import {setValue} from '../command.js';
import {adapterFor} from '../drivers/adapter.js';
import type {DriverInstance} from '../session-store.js';
import {visibleRect} from '../tools/gestures/handlers/geometry.js';
import {buildPinchActions, pinchDurationMs, resolveElementPinchTarget} from '../tools/gestures/handlers/pinch.js';
import {performW3CDrag} from '../tools/gestures/handlers/swipe-scroll.js';
import {
  DEFAULT_LONG_PRESS_DURATION_MS,
  DOUBLE_TAP_GAP_MS,
  DOUBLE_TAP_MOVE_MS,
  doubleTapElement,
} from '../tools/gestures/handlers/tap.js';
import {readWebElementId} from '../tools/tool-response.js';
import {secretProblem} from '../utils/secrets.js';
import type {DesktopObservation} from './desktop.js';
import {editableRoles, type Control} from './snapshot.js';

const ref = z.number().int().nonnegative();
/** Effective duration when short holds are enabled. */
export const shortHoldMs = 800;
/** Shared validation for live and recorded pinch scales. */
export const pinchScale = z
  .number()
  .positive()
  .refine((value) => value !== 1);
export const actionStep = z.union([
  z.strictObject({action: z.enum(['tap', 'double_tap', 'clear', 'long_press']), ref}),
  z.strictObject({
    action: z.literal('pinch_zoom'),
    ref,
    scale: pinchScale.describe('>1 zoom in, 0 < scale < 1 zoom out.'),
  }),
  z.strictObject({
    action: z.literal('drag'),
    ref,
    toRef: ref.describe('Drop on another visible ref in this snapshot.'),
  }),
  z.strictObject({action: z.literal('type'), ref, text: z.string().min(1)}),
]);
export type AgentAction = z.infer<typeof actionStep>;

export function editsText(step: AgentAction) {
  return step.action === 'type' || step.action === 'clear';
}

export function validateActionRefs(steps: AgentAction[], controls: Control[]) {
  for (const step of steps) {
    const target = controls[step.ref];
    if (!target || (step.action === 'drag' && !controls[step.toRef])) {
      return 'Unknown ref. Check the snapshot rows.';
    }
    if (editsText(step) && !editableRoles.has(target.row[0])) {
      return 'Text entry and clear require an editable field ref.';
    }
    const problem = step.action === 'type' ? secretProblem(step.text) : undefined;
    if (problem) {
      return problem;
    }
    if (step.action === 'drag' && step.ref === step.toRef) {
      return 'Drag requires two distinct refs.';
    }
  }
}

export interface AgentDriver {
  desktop?: DesktopObservation;
  driver: DriverInstance;
  xcuitest: boolean;
  uiautomator2: boolean;
  capabilities?: Record<string, unknown>;
}

const lookupFailures = {
  missing: 'No matching control',
  ambiguous: 'Multiple matches (ambiguous). Narrow the scope before acting',
  stale: 'Target was replaced (stale). Verify the new target',
  unresolved: 'Could not resolve a unique control',
};

// Distinguish a failed lookup from an uncertain gesture. Never replay a gesture.
export class UnresolvedRefError extends Error {
  constructor(
    readonly selector: string,
    readonly reason: keyof typeof lookupFailures,
  ) {
    super(lookupFailures[reason]);
  }
}

/** Resolve a current control using the same lookup path as ref actions. */
export function refResolver(driver: DriverInstance, desktop?: DesktopObservation) {
  const uniqueId = async (strategy: string, selector: string) => {
    const matches = await adapterFor(driver).findElements(strategy, selector);
    // A class chain is only a hint. Diagnose the authoritative XPath lookup.
    if (strategy === 'xpath' && Array.isArray(matches) && matches.length !== 1) {
      throw new UnresolvedRefError(selector, matches.length ? 'ambiguous' : 'missing');
    }
    return Array.isArray(matches) && matches.length === 1 && readWebElementId(matches[0]);
  };
  return async (target: Control, selector = target.selector) => {
    if (target.iosClassChain) {
      try {
        const id = await uniqueId('-ios class chain', target.iosClassChain);
        if (id) {
          return id;
        }
      } catch (error) {
        // Older WDA versions cannot parse parent axes. Transport and session
        // errors still invalidate the generation before any further dispatch.
        if (!/invalid selector|class chain query parse|unexpected character|unsupported locator/i.test(String(error))) {
          throw error;
        }
      }
    }
    if (desktop) {
      const result = await desktop.resolve(target);
      if (result.reason) {
        throw new UnresolvedRefError(selector, result.reason);
      }
      if (result.id) {
        return result.id;
      }
    }
    const id = await uniqueId('xpath', selector);
    if (!id) {
      throw new UnresolvedRefError(selector, 'unresolved');
    }
    return id;
  };
}

async function androidSwipeDensity({driver, uiautomator2, capabilities}: AgentDriver, width: number) {
  if (!uiautomator2 && String(capabilities?.platformName).toLowerCase() !== 'android') {
    return {density: 0, scale: '0'};
  }
  const ratio = capabilities?.pixelRatio ?? capabilities?.['appium:pixelRatio'];
  const dpi = capabilities?.deviceScreenDensity ?? capabilities?.['appium:deviceScreenDensity'];
  const pixelRatio = Number(ratio);
  let density = pixelRatio || Number(dpi) / 160;
  let scale = pixelRatio ? 'pixelRatio' : 'dpi/160';
  if (uiautomator2 && !(Number.isFinite(density) && density > 0)) {
    // An attached session may only have its requested capabilities.
    const displays = await adapterFor(driver)
      .execute('mobile: listDisplays', {})
      .catch(() => undefined);
    if (Array.isArray(displays)) {
      const display = displays.find((item) => item?.isDefault && item.metrics?.widthPixels === width);
      density = display?.metrics?.density;
      scale = 'default display metrics.density';
    }
  }
  return Number.isFinite(density) && density > 0 ? {density, scale} : {density: 0, scale: '0'};
}

const backMarginDp = 32;
const swipeMs = 300;
const touchSlopDp = 8;
const probePaddingPx = 2;

// Describe a successful plan, without persisting a trace or exposing screen coordinates.
// Use the same insets and timing as the dispatched swipe. Both directions share one formula.
function describeSwipe(inset: number, scale: string, nested: boolean) {
  const geometry =
    `W3C touch. Use fresh visible anchor (x,y,w,h), window edges A,B, d=${scale}. ` +
    `Y=floor(y+h/2), L=ceil(x+w*${inset}), R=floor(x+w*${1 - inset}), M=ceil(${backMarginDp}*d). ` +
    'Reveal left: S=max(L,A+M), E=R. Reveal right: S=min(R,B-M), E=L. At Y, move(X,ms). ';
  const finish = `move(E,${swipeMs}), up.`;
  if (!nested) {
    return geometry + 'move(S,0), down, ' + finish;
  }
  return (
    geometry +
    `P=round(${touchSlopDp}*d). For right only set S=min(S,floor(x+w)-P-${probePaddingPx}). T=S+P. ` +
    'move(S,0), down, pause(40), move(T+0.8,16), pause(50), move(T-round(2*d),32), pause(32), ' +
    finish
  );
}

export async function prepareHorizontalSwipe(
  device: AgentDriver,
  target: Control,
  direction: 'left' | 'right',
  nestedSwipe = false,
) {
  if (nestedSwipe && !device.uiautomator2) {
    throw new Error('nestedSwipe requires UiAutomator2');
  }
  const {driver} = device;
  const id = await refResolver(driver)(target);
  const commands = adapterFor(driver);
  const window = await commands.getWindowRect();
  const rect = visibleRect(await commands.getElementRect(id), window);
  if (!(rect.width >= 1 && rect.height >= 1)) {
    throw new Error('Scroll anchor is offscreen');
  }
  const y = Math.floor(rect.y + rect.height / 2);
  const {density, scale} = await androidSwipeDensity(device, window.width);
  // Android drivers don't report the system gesture insets. Reserve a
  // density-scaled margin for Back at the starting edge, not the release edge.
  const margin = Math.ceil(backMarginDp * density);
  // A parent can intercept a nested swipe. Keep the shorter travel in that case.
  const inset = margin && !target.nestedScroll ? 0.1 : 0.2;
  const left = Math.ceil(rect.x + rect.width * inset);
  const right = Math.floor(rect.x + rect.width * (1 - inset));
  const towardRight = direction === 'right';
  const startX = towardRight
    ? Math.min(right, (window.x ?? 0) + window.width - margin)
    : Math.max(left, (window.x ?? 0) + margin);
  const endX = towardRight ? left : right;
  // The rightward probe adds travel to a leftward drag. Check its length
  // after planning the probe, but never allow a zero or reversed swipe.
  const minSpan = nestedSwipe && towardRight ? 1 : 10;
  if ((towardRight ? startX - endX : endX - startX) < minSpan) {
    throw new Error('Scroll anchor is too narrow for a swipe');
  }
  const describe = () => describeSwipe(inset, scale, nestedSwipe);
  if (!nestedSwipe) {
    return {id, describe, perform: () => performW3CDrag(driver, {startX, startY: y, endX, endY: y}, swipeMs, 0)};
  }
  const actions = nestedSwipeActions(startX, endX, y, rect.x + rect.width, density);
  return {
    id,
    describe,
    perform: () =>
      commands.performActions([{type: 'pointer', id: 'finger1', parameters: {pointerType: 'touch'}, actions}]),
  };
}

function nestedSwipeActions(startX: number, endX: number, y: number, rightEdge: number, density: number) {
  if (!density) {
    throw new Error('nestedSwipe requires Android display density');
  }
  // Some parents truncate X while their children round it. Move right just
  // past the estimated 8 dp touch slop for the child, then back before dragging.
  const slop = Math.round(touchSlopDp * density);
  // A previous swipe may have left only part of the child visible. Make room
  // for the rightward move without shifting the release point.
  const movingLeft = startX > endX;
  const downX = movingLeft ? Math.min(startX, Math.floor(rightEdge) - slop - probePaddingPx) : startX;
  const threshold = downX + slop;
  const probe = threshold + 0.8;
  const dragStartX = threshold - Math.round(2 * density);
  // Keep existing paths. If clipping leaves less than 10 px from touch-down,
  // require the actual drag after the probe to cover 10 dp (at least 10 px).
  const minDrag = Math.max(10, Math.round(10 * density));
  const shortLeftDrag = downX - endX < 10 && dragStartX - endX < minDrag;
  if (movingLeft ? shortLeftDrag : probe >= endX) {
    throw new Error('Scroll anchor is too narrow for nestedSwipe');
  }
  const move = (x: number, duration: number) => ({type: 'pointerMove', x, y, duration});
  const pause = (duration: number) => ({type: 'pause', duration});
  return [
    move(downX, 0),
    {type: 'pointerDown', button: 0},
    pause(40),
    move(probe, 16),
    pause(50),
    move(dragStartX, 32),
    pause(32),
    move(endX, swipeMs),
    {type: 'pointerUp', button: 0},
  ];
}

const DRAG_HOLD_MS = 600;
const DRAG_MOVE_MS = 600;

// Android's scale detector needs a minimum span before it starts reporting scale factors.
// Use the visible diagonal, leaving a margin on each side of the bound control.
const PINCH_RADIUS_RATIO = 0.45;

function refPinchTarget(rect: Rect, window: Rect, uiautomator2: boolean) {
  if (!uiautomator2) {
    const {cx, cy, spread} = resolveElementPinchTarget(rect, window);
    if (!(cy >= rect.y && cy < rect.y + rect.height)) {
      return;
    }
    return {cx, cy, spread: Math.min(spread, Math.floor(cx - rect.x), Math.floor(rect.x + rect.width - 1 - cx))};
  }

  const {x, y, width, height} = visibleRect(rect, window);
  const axis = (origin: number, size: number) => {
    const center = Math.floor(origin + size / 2);
    const radius = Math.floor(Math.min(PINCH_RADIUS_RATIO * size, center - origin, origin + size - 1 - center));
    return {center, radius};
  };
  const horizontal = axis(x, width);
  const vertical = axis(y, height);
  if (!(vertical.radius >= 0)) {
    return;
  }
  return {cx: horizontal.center, cy: vertical.center, spread: horizontal.radius, spreadY: vertical.radius};
}

// Describe each action kind once, without retaining step data or reading the device again.
export function describeRefGestures(
  steps: AgentAction[],
  {xcuitest, uiautomator2}: AgentDriver,
  holdMs = DEFAULT_LONG_PRESS_DURATION_MS,
) {
  const gestures: Record<string, string> = {};
  for (const action of new Set(steps.map((step) => step.action))) {
    switch (action) {
      case 'drag':
        gestures.drag =
          'W3C touch. Intersect each fresh element rect with the window. Use floor(x+w/2), floor(y+h/2) of each visible rect. ' +
          `Move to source center in 0 ms, down, pause ${DRAG_HOLD_MS} ms, move to destination center in ${DRAG_MOVE_MS} ms, up.`;
        break;
      case 'long_press':
        gestures.long_press = xcuitest
          ? `XCUITest mobile: touchAndHold with elementId and duration ${holdMs / 1000} s.`
          : `UiAutomator2 mobile: longClickGesture with elementId and duration ${holdMs} ms. ` +
            `W3C alternative: one touch, move to floor(x+w/2), floor(y+h/2) of the fresh element rect in 0 ms, down, pause ${holdMs} ms, up.`;
        break;
      case 'double_tap':
        gestures.double_tap = xcuitest
          ? 'XCUITest mobile: doubleTap with elementId.'
          : `W3C touch. Move to floor(x+w/2), floor(y+h/2) of the fresh element rect in ${DOUBLE_TAP_MOVE_MS} ms, down, up, pause ${DOUBLE_TAP_GAP_MS} ms, down, up.`;
        break;
      case 'pinch_zoom':
        if (uiautomator2) {
          gestures.pinch_zoom =
            'W3C two simultaneous touches. Intersect the fresh element rect with the window. ' +
            'For each axis of this visible rect (origin p, size n), c=floor(p+n/2), ' +
            `D=floor(min(${PINCH_RADIUS_RATIO}*n,c-p,p+n-1-c)). For scale s>1 use radii max(1,floor(D/s)) to D, ` +
            'for s<1 use D to max(1,floor(D*s)). Keep zero radii zero. ' +
            `For signs -1,+1 use c+sign*radius on both axes. Move to start in 0 ms, down, move to end in ${pinchDurationMs()} ms, up.`;
          break;
        }
        gestures.pinch_zoom =
          'W3C two simultaneous touches. Use fresh element rect E and window W. ' +
          'Center x=floor((max(E.x,W.x)+min(E.x+E.width,W.x+W.width))/2), y likewise with heights. ' +
          'Let e,w be the shorter sides of E,W. D=min(max(floor(.3*e),floor(.15*w)),floor(.3*w)). ' +
          'Cap D by distances from center to all W edges and by floor(x-E.x) and floor(E.x+E.width-1-x) (last pixel = origin+size-1). ' +
          'For scale s>1 use radii max(1,floor(D/s)) to D. For s<1 use D to max(1,floor(D*s)). ' +
          `For signs -1,+1 move to (x+sign*startRadius,y) in 0 ms, down, move to (x+sign*endRadius,y) in ${pinchDurationMs()} ms, up.`;
        break;
    }
  }
  return Object.keys(gestures).length ? gestures : undefined;
}

const actionNames: Record<AgentAction['action'], string> = {
  drag: 'Drag',
  tap: 'Tap',
  double_tap: 'Double tap',
  long_press: 'Long press',
  pinch_zoom: 'Pinch zoom',
  type: 'Text entry',
  clear: 'Clear',
};

async function bindActionRefs({driver, desktop}: AgentDriver, steps: AgentAction[], controls: Control[]) {
  const resolveId = refResolver(driver, desktop);
  // Bind the first target last so its lookup also serves as the first dispatch check.
  // Later steps must still resolve to the IDs bound before any mutation.
  const bound = new Map<Control, string>();
  const edited = new Set<Control>();
  const targets = new Set(
    steps.flatMap((step) =>
      step.action === 'drag' ? [controls[step.ref], controls[step.toRef]] : [controls[step.ref]],
    ),
  );
  for (const target of targets) {
    if (target !== controls[steps[0].ref]) {
      bound.set(target, await resolveId(target));
    }
  }
  const resolveBound = async (target: Control) => {
    const id = await resolveId(target, edited.has(target) ? target.afterEditSelector : undefined);
    if (bound.has(target) && bound.get(target) !== id) {
      throw new UnresolvedRefError(target.selector, 'stale');
    }
    bound.set(target, id);
    return id;
  };
  return {resolveBound, edited};
}

async function dragCoordinates(driver: DriverInstance, id: string, destination: string) {
  if (destination === id) {
    throw new Error('Drag endpoints resolve to the same element');
  }
  const commands = adapterFor(driver);
  const window = await commands.getWindowRect();
  const center = async (element: string) => {
    const rect = visibleRect(await commands.getElementRect(element), window);
    if (!(rect.width >= 1 && rect.height >= 1)) {
      throw new Error('Drag endpoint is offscreen');
    }
    return {x: Math.floor(rect.x + rect.width / 2), y: Math.floor(rect.y + rect.height / 2)};
  };
  const from = await center(id);
  const to = await center(destination);
  if (from.x === to.x && from.y === to.y) {
    throw new Error('Drag endpoints overlap');
  }
  return {startX: from.x, startY: from.y, endX: to.x, endY: to.y};
}

/** Only the parameters used by the dispatch path, with explicit endpoint roles. */
export type NativeAction<T> =
  | {action: 'tap' | 'double_tap'; target: T}
  | {action: 'long_press'; target: T; durationMs: number}
  | {action: 'pinch_zoom'; target: T; scale: number}
  | {action: 'drag'; target: T; destination: T};

/** A ref and its actual dispatch binding, valid only during inspection. */
export interface Binding {
  control: Control;
  ref: number;
  id: string;
}

/** Resolve each bound ref and optionally inspect its target before the final scope check. */
export async function performRefActions(
  device: AgentDriver,
  steps: AgentAction[],
  controls: Control[],
  checkScope: () => Promise<void>,
  progress: {stage: string; completed: number},
  refLongPressMs = DEFAULT_LONG_PRESS_DURATION_MS,
  inspection?: {
    inspect: (action: NativeAction<Binding>, step: number) => Promise<void>;
    inspectEdit?: (action: 'clear' | 'type', step: number, target: Control['editTarget'], id: string) => Promise<void>;
  },
) {
  const {driver, xcuitest, uiautomator2, desktop} = device;
  if (!xcuitest && !uiautomator2 && steps.some((step) => step.action === 'long_press')) {
    throw new Error('Long press requires XCUITest or UiAutomator2');
  }

  const {inspect, inspectEdit} = inspection ?? {};
  const desktopTap = await desktop?.prepareTap();
  const {resolveBound, edited} = await bindActionRefs(device, steps, controls);
  for (const step of steps) {
    const target = controls[step.ref];
    const name = actionNames[step.action];
    progress.stage = progress.completed ? `Next ${name.toLowerCase()} not dispatched` : 'No action dispatched';
    if (steps.length > 1) {
      await checkScope();
    }
    const id = await resolveBound(target);
    if (step.action === 'type' || step.action === 'clear') {
      if (inspectEdit) {
        await inspectEdit(step.action, progress.completed, target.editTarget, id);
      }
    } else if (inspect && step.action !== 'drag') {
      const binding = {control: target, ref: step.ref, id};
      const {action} = step;
      if (action === 'long_press') {
        await inspect({action, target: binding, durationMs: refLongPressMs}, progress.completed);
      } else if (action === 'pinch_zoom') {
        await inspect({action, target: binding, scale: step.scale}, progress.completed);
      } else {
        await inspect({action, target: binding}, progress.completed);
      }
    }
    await checkScope();
    if (step.action !== 'pinch_zoom' && step.action !== 'drag') {
      progress.stage = unknownOutcome(name);
    }
    switch (step.action) {
      case 'drag': {
        const destination = await resolveBound(controls[step.toRef]);
        if (inspect) {
          await inspect(
            {
              action: 'drag',
              target: {control: target, ref: step.ref, id},
              destination: {control: controls[step.toRef], ref: step.toRef, id: destination},
            },
            progress.completed,
          );
        }
        const coordinates = await dragCoordinates(driver, id, destination);
        await checkScope();
        progress.stage = unknownOutcome('Drag');
        await performW3CDrag(driver, coordinates, DRAG_MOVE_MS, DRAG_HOLD_MS);
        break;
      }
      case 'pinch_zoom': {
        const commands = adapterFor(driver);
        const rect = await commands.getElementRect(id);
        const windowRect = await commands.getWindowRect();
        const center = refPinchTarget(rect, windowRect, uiautomator2);
        if (!center || !Number.isFinite(center.spread) || center.spread < 2) {
          throw new Error('No space for pinch on the visible target');
        }
        const pinch = buildPinchActions(center, step.scale);
        await checkScope();
        progress.stage = unknownOutcome(name);
        await commands.performActions(pinch);
        break;
      }
      case 'tap':
        if (desktopTap) {
          await desktopTap(id);
        } else {
          await adapterFor(driver).elementClick(id);
        }
        break;
      case 'double_tap':
        if (xcuitest) {
          await adapterFor(driver).execute('mobile: doubleTap', {elementId: id});
        } else {
          await doubleTapElement(driver, id, checkScope);
        }
        break;
      case 'long_press':
        // A lost response can follow a successful hold. Propagate it so the caller inspects the new screen.
        if (xcuitest) {
          await adapterFor(driver).execute('mobile: touchAndHold', {
            elementId: id,
            duration: refLongPressMs / 1000,
          });
        } else {
          await adapterFor(driver).execute('mobile: longClickGesture', {
            elementId: id,
            duration: refLongPressMs,
          });
        }
        break;
      case 'clear':
        await adapterFor(driver).clearElement(id);
        break;
      case 'type':
        // A driver error may echo sendKeys arguments.
        try {
          await setValue(driver, id, step.text);
        } catch {
          throw new Error('Driver failed to enter text');
        }
        break;
    }
    if (editsText(step)) {
      edited.add(target);
    }
    progress.completed++;
    progress.stage = `${name} completed, observation failed`;
  }
}

export function unknownOutcome(action: string, detail = '') {
  return `${action} outcome unknown${detail}. Do not repeat the action. Read the intended result explicitly (use a named display if needed) and stop if uncertain`;
}
