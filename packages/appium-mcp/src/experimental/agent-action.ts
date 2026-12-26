import {z} from 'zod';

import {setValue} from '../command.js';
import {adapterFor} from '../drivers/adapter.js';
import type {DriverInstance} from '../session-store.js';
import {visibleRect} from '../tools/gestures/handlers/geometry.js';
import {buildPinchActions, resolveElementPinchTarget} from '../tools/gestures/handlers/pinch.js';
import {performW3CDrag} from '../tools/gestures/handlers/swipe-scroll.js';
import {DEFAULT_LONG_PRESS_DURATION_MS, doubleTapElement} from '../tools/gestures/handlers/tap.js';
import {readWebElementId} from '../tools/tool-response.js';
import type {DesktopObservation} from './desktop.js';
import type {Control} from './snapshot.js';

const ref = z.number().int().nonnegative();
export const actionStep = z.union([
  z.strictObject({action: z.enum(['tap', 'double_tap', 'clear', 'long_press']), ref}),
  z.strictObject({
    action: z.literal('pinch_zoom'),
    ref,
    scale: z
      .number()
      .positive()
      .refine((value) => value !== 1)
      .describe('>1 zoom in, 0 < scale < 1 zoom out.'),
  }),
  z.strictObject({
    action: z.literal('drag'),
    ref,
    toRef: ref.describe('Drop on another visible ref in this snapshot.'),
  }),
  z.strictObject({action: z.literal('type'), ref, text: z.string().min(1)}),
]);
export type AgentAction = z.infer<typeof actionStep>;

export interface AgentDriver {
  desktop?: DesktopObservation;
  driver: DriverInstance;
  xcuitest: boolean;
  uiautomator2: boolean;
}

// Distinguish a failed lookup from an uncertain gesture. Never replay a gesture.
export class UnresolvedRefError extends Error {
  constructor(readonly selector: string) {
    super('Control disappeared or is ambiguous');
  }
}

function refResolver(driver: DriverInstance, desktop?: DesktopObservation) {
  const uniqueId = async (strategy: string, selector: string) => {
    const matches = await adapterFor(driver).findElements(strategy, selector);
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
    const id = desktop ? await desktop.resolve(target) : await uniqueId('xpath', selector);
    if (!id) {
      throw new UnresolvedRefError(selector);
    }
    return id;
  };
}

export async function horizontalSwipeAtRef(driver: DriverInstance, target: Control, direction: 'left' | 'right') {
  const id = await refResolver(driver)(target);
  const commands = adapterFor(driver);
  const window = await commands.getWindowRect();
  const rect = visibleRect(await commands.getElementRect(id), window);
  if (!(rect.width >= 1 && rect.height >= 1)) {
    throw new Error('Scroll anchor is offscreen');
  }
  const y = Math.floor(rect.y + rect.height / 2);
  // A HorizontalScrollView can consume part of the movement before it starts
  // scrolling. Leave enough travel to pass the halfway point of a snapping card.
  const inset = target.inHorizontalScrollView ? 0.1 : 0.2;
  const left = Math.ceil(rect.x + rect.width * inset);
  const right = Math.floor(rect.x + rect.width * (1 - inset));
  if (right - left < 10) {
    throw new Error('Scroll anchor is too narrow for a swipe');
  }
  const [startX, endX] = direction === 'right' ? [right, left] : [left, right];
  return {startX, startY: y, endX, endY: y};
}

export async function performRefActions(
  {driver, xcuitest, uiautomator2, desktop}: AgentDriver,
  steps: AgentAction[],
  controls: Control[],
  checkScope: () => Promise<void>,
  progress: {stage: string; completed: number},
  refLongPressMs = DEFAULT_LONG_PRESS_DURATION_MS,
) {
  if (!xcuitest && !uiautomator2 && steps.some((step) => step.action === 'long_press')) {
    throw new Error('Long press requires XCUITest or UiAutomator2');
  }

  const desktopTap = await desktop?.prepareTap();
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
      throw new Error('Target was replaced');
    }
    bound.set(target, id);
    return id;
  };
  for (const step of steps) {
    const target = controls[step.ref];
    const name = {
      drag: 'Drag',
      tap: 'Tap',
      double_tap: 'Double tap',
      long_press: 'Long press',
      pinch_zoom: 'Pinch zoom',
      type: 'Text entry',
      clear: 'Clear',
    }[step.action];
    progress.stage = progress.completed ? `Next ${name.toLowerCase()} not dispatched` : 'No action dispatched';
    if (steps.length > 1) {
      await checkScope();
    }
    const id = await resolveBound(target);
    await checkScope();
    if (step.action !== 'pinch_zoom' && step.action !== 'drag') {
      progress.stage = `${name} outcome unknown`;
    }
    switch (step.action) {
      case 'drag': {
        const destination = await resolveBound(controls[step.toRef]);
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
        await checkScope();
        progress.stage = 'Drag outcome unknown';
        await performW3CDrag(driver, {startX: from.x, startY: from.y, endX: to.x, endY: to.y}, 600, 600);
        break;
      }
      case 'pinch_zoom': {
        const rect = await adapterFor(driver).getElementRect(id);
        const windowRect = await adapterFor(driver).getWindowRect();
        const target = resolveElementPinchTarget(rect, windowRect);
        // Keep both fingers inside the visible portion of the bound control.
        target.spread = Math.min(
          target.spread,
          Math.floor(target.cx - rect.x),
          Math.floor(rect.x + rect.width - 1 - target.cx),
        );
        if (!(target.spread >= 2 && target.cy >= rect.y && target.cy < rect.y + rect.height)) {
          throw new Error('No space for pinch on the visible target');
        }
        const pinch = buildPinchActions(target, step.scale);
        await checkScope();
        progress.stage = `${name} outcome unknown`;
        await adapterFor(driver).performActions(pinch);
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
    if (step.action === 'type' || step.action === 'clear') {
      edited.add(target);
    }
    progress.completed++;
    progress.stage = `${name} completed, observation failed`;
  }
}
