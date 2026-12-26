import {z} from 'zod';

import {setValue} from '../command.js';
import {adapterFor} from '../drivers/adapter.js';
import type {DriverInstance} from '../session-store.js';
import {buildPinchActions, resolveElementPinchTarget} from '../tools/gestures/handlers/pinch.js';
import {DEFAULT_LONG_PRESS_DURATION_MS, doubleTapElement} from '../tools/gestures/handlers/tap.js';
import {readWebElementId} from '../tools/tool-response.js';
import type {DesktopObservation} from './desktop.js';
import type {Control} from './snapshot.js';

export const ref = z.number().int().nonnegative();
export const snapshotScope = {sessionId: z.string().optional(), snapshot: z.string()};
export const refActions = ['tap', 'double_tap', 'clear'] as const;
export const compactRefActions = [...refActions, 'long_press'] as const;

export function actionStep(actions: typeof refActions | typeof compactRefActions) {
  return z.union([
    z.strictObject({action: z.enum(actions), ref}),
    z.strictObject({
      action: z.literal('pinch_zoom'),
      ref,
      scale: z
        .number()
        .positive()
        .refine((value) => value !== 1)
        .describe('>1 zoom in, 0 < scale < 1 zoom out.'),
    }),
    z.strictObject({action: z.literal('type'), ref, text: z.string().min(1)}),
  ]);
}
export type AgentAction = z.infer<ReturnType<typeof actionStep>>;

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

export async function performRefActions(
  {driver, xcuitest, uiautomator2, desktop}: AgentDriver,
  steps: AgentAction[],
  targets: Control[],
  checkScope: () => Promise<void>,
  progress: {stage: string; completed: number},
  refLongPressMs = DEFAULT_LONG_PRESS_DURATION_MS,
) {
  if (!xcuitest && !uiautomator2 && steps.some((step) => step.action === 'long_press')) {
    throw new Error('Long press requires XCUITest or UiAutomator2');
  }

  const desktopTap = await desktop?.prepareTap();
  const uniqueId = async (strategy: string, selector: string) => {
    const matches = await adapterFor(driver).findElements(strategy, selector);
    return Array.isArray(matches) && matches.length === 1 && readWebElementId(matches[0]);
  };
  const resolveId = async (target: Control, selector = target.selector) => {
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
  // Bind the first target last so its lookup also serves as the first dispatch check.
  // Later steps must still resolve to the IDs bound before any mutation.
  const bound = new Map<Control, string>();
  const edited = new Set<Control>();
  for (const target of new Set(targets)) {
    if (target !== targets[0]) {
      bound.set(target, await resolveId(target));
    }
  }
  for (const [i, target] of targets.entries()) {
    const step = steps[i];
    const name = {
      tap: 'Tap',
      double_tap: 'Double tap',
      long_press: 'Long press',
      pinch_zoom: 'Pinch zoom',
      type: 'Text entry',
      clear: 'Clear',
    }[step.action];
    progress.stage = progress.completed ? `Next ${name.toLowerCase()} not dispatched` : 'No action dispatched';
    if (targets.length > 1) {
      await checkScope();
    }
    const id = await resolveId(target, edited.has(target) ? target.afterEditSelector : undefined);
    if (i === 0) {
      bound.set(target, id);
    } else if (bound.get(target) !== id) {
      throw new Error('Target was replaced');
    }
    await checkScope();
    if (step.action !== 'pinch_zoom') {
      progress.stage = `${name} outcome unknown`;
    }
    switch (step.action) {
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
