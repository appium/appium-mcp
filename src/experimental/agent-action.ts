import {z} from 'zod';

import {clearElement, elementClick, execute, findElements, setValue} from '../command.js';
import {isXCUITestDriverSession, type SessionInfo} from '../session-store.js';
import {doubleTapElement} from '../tools/gestures/handlers/tap.js';
import {readWebElementId} from '../tools/tool-response.js';
import type {Control} from './snapshot.js';

export const ref = z.number().int().nonnegative();
export const snapshotScope = {sessionId: z.string().optional(), snapshot: z.string()};
export const step = z.union([
  z.strictObject({action: z.enum(['tap', 'double_tap', 'clear']), ref}),
  z.strictObject({action: z.literal('type'), ref, text: z.string().min(1)}),
]);
export type AgentAction = z.infer<typeof step>;

export async function performRefActions(
  session: SessionInfo,
  steps: AgentAction[],
  targets: Control[],
  checkScope: () => Promise<void>,
  progress: {stage: string; completed: number},
) {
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
    const name = {tap: 'Tap', double_tap: 'Double tap', type: 'Text entry', clear: 'Clear'}[step.action];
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
        if (isXCUITestDriverSession(session.driver) || session.metadata.automationName?.toLowerCase() === 'xcuitest') {
          await execute(session.driver, 'mobile: doubleTap', {elementId: id});
        } else {
          await doubleTapElement(session.driver, id, checkScope);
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
