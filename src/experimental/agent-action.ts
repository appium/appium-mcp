import {z} from 'zod';

import {clearElement, elementClick, execute, findElements, setValue} from '../command.js';
import {isAndroidUiautomator2DriverSession, isXCUITestDriverSession, type SessionInfo} from '../session-store.js';
import {DEFAULT_LONG_PRESS_DURATION_MS, doubleTapElement} from '../tools/gestures/handlers/tap.js';
import {readWebElementId} from '../tools/tool-response.js';
import type {Control} from './snapshot.js';

export const ref = z.number().int().nonnegative();
export const snapshotScope = {sessionId: z.string().optional(), snapshot: z.string()};
export const refActions = ['tap', 'double_tap', 'clear'] as const;
export const compactRefActions = [...refActions, 'long_press'] as const;

export function actionStep(actions: typeof refActions | typeof compactRefActions) {
  return z.union([
    z.strictObject({action: z.enum(actions), ref}),
    z.strictObject({action: z.literal('type'), ref, text: z.string().min(1)}),
  ]);
}
export type AgentAction = z.infer<ReturnType<typeof actionStep>>;

export async function performRefActions(
  session: SessionInfo,
  steps: AgentAction[],
  targets: Control[],
  checkScope: () => Promise<void>,
  progress: {stage: string; completed: number},
  refLongPressMs = DEFAULT_LONG_PRESS_DURATION_MS,
) {
  const automation = session.metadata.automationName?.toLowerCase();
  const ios = isXCUITestDriverSession(session.driver) || automation === 'xcuitest';
  if (
    steps.some((step) => step.action === 'long_press') &&
    !ios &&
    !isAndroidUiautomator2DriverSession(session.driver) &&
    automation !== 'uiautomator2'
  ) {
    throw new Error('Long press requires XCUITest or UiAutomator2');
  }

  const resolveId = async (target: Control, selector = target.selector) => {
    if (target.iosClassChain) {
      try {
        const matches = await findElements(session.driver, '-ios class chain', target.iosClassChain);
        const id = Array.isArray(matches) && matches.length === 1 && readWebElementId(matches[0]);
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
    const matches = await findElements(session.driver, 'xpath', selector);
    const id = Array.isArray(matches) && matches.length === 1 && readWebElementId(matches[0]);
    if (!id) {
      throw new Error('Control disappeared or is ambiguous');
    }
    return id;
  };
  // Bind all targets before the first mutation. Never substitute a new
  // WebDriver element with the same label after an earlier tap.
  const bound = new Map<Control, string>();
  const edited = new Set<Control>();
  for (const target of targets) {
    if (!bound.has(target)) {
      bound.set(target, await resolveId(target));
    }
  }
  for (const [i, target] of targets.entries()) {
    const id = bound.get(target);
    if (!id) {
      throw new Error('Missing bound element');
    }
    const step = steps[i];
    const name = {tap: 'Tap', double_tap: 'Double tap', long_press: 'Long press', type: 'Text entry', clear: 'Clear'}[
      step.action
    ];
    progress.stage = progress.completed ? `Next ${name.toLowerCase()} not dispatched` : 'No action dispatched';
    if (targets.length > 1) {
      await checkScope();
      const selector = edited.has(target) ? (target.afterEditSelector ?? target.selector) : target.selector;
      if ((await resolveId(target, selector)) !== id) {
        throw new Error('Target was replaced');
      }
    }
    await checkScope();
    progress.stage = `${name} outcome unknown`;
    switch (step.action) {
      case 'tap':
        await elementClick(session.driver, id);
        break;
      case 'double_tap':
        if (ios) {
          await execute(session.driver, 'mobile: doubleTap', {elementId: id});
        } else {
          await doubleTapElement(session.driver, id, checkScope);
        }
        break;
      case 'long_press':
        // A lost response can follow a successful hold. Propagate it so the caller inspects the new screen.
        if (ios) {
          await execute(session.driver, 'mobile: touchAndHold', {
            elementId: id,
            duration: refLongPressMs / 1000,
          });
        } else {
          await execute(session.driver, 'mobile: longClickGesture', {
            elementId: id,
            duration: refLongPressMs,
          });
        }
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
    if (step.action === 'type' || step.action === 'clear') {
      edited.add(target);
    }
    progress.completed++;
    progress.stage = `${name} completed, observation failed`;
  }
}
