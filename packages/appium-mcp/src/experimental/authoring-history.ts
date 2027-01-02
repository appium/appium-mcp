import type {AgentAction} from './agent-action.js';
import type {Observation, ScrollRequest} from './screen-reader.js';
import type {ActionCapture, LocatorEvidence} from './tap-locator.js';

const maxSteps = 32;
type Locator = LocatorEvidence['locator'];
type AuthoringStep =
  | {action: 'scroll'; direction: ScrollRequest['direction']; count: number; anchor: Locator}
  | {action: AgentAction['action']; target: Locator; destination?: Locator; scale?: number};
type Evidence = ReturnType<ActionCapture['finish']>;

function verified(check?: LocatorEvidence) {
  return check?.unique && check.sameElement ? check.locator : null;
}

/** One live trace session. Keep only the fields needed to reconstruct acknowledged operations. */
export class AuthoringHistory {
  readonly steps: AuthoringStep[] = [];
  stopped?: 'finished' | 'interrupted' | 'limit';

  stop(reason: NonNullable<AuthoringHistory['stopped']>) {
    this.stopped ??= reason;
  }

  private append(step: AuthoringStep) {
    if (this.steps.length === maxSteps) {
      this.stop('limit');
    }
    if (!this.stopped) {
      this.steps.push(step);
    }
  }

  observe(actions: AgentAction[], evidence: Evidence, scroll: ScrollRequest | undefined, reading: Observation) {
    if (this.stopped) {
      return;
    }
    if (scroll && reading.scrolls) {
      this.append({
        action: 'scroll',
        direction: scroll.direction,
        count: reading.scrolls,
        anchor: verified(reading.anchorLocator),
      });
    }
    for (const [step, action] of actions.entries()) {
      const gestures = evidence.gestureLocators?.filter((item) => item.step === step);
      const target =
        evidence.tapLocators?.find((item) => item.step === step) ??
        evidence.editLocators?.find((item) => item.step === step) ??
        gestures?.find((item) => item.endpoint === 'target');
      this.append({
        action: action.action,
        target: verified(target),
        ...(action.action === 'drag'
          ? {destination: verified(gestures?.find((item) => item.endpoint === 'destination'))}
          : {}),
        ...(action.action === 'pinch_zoom' ? {scale: action.scale} : {}),
      });
    }
  }
}
