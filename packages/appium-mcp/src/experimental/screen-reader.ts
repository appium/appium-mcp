import {setTimeout as delay} from 'node:timers/promises';
import {isDeepStrictEqual} from 'node:util';

import {z} from 'zod';

import {adapterFor} from '../drivers/adapter.js';
import {FLIPPED_DIRECTION, performScreenScroll} from '../tools/gestures/handlers/swipe-scroll.js';
import {unknownOutcome, prepareHorizontalSwipe, type AgentAction, type AgentDriver} from './agent-action.js';
import {watchLabel, type LabelWatch} from './label-watch.js';
import {screenText, type Screen, type Snapshot} from './observation.js';
import {
  controlsFromWda,
  controlsFromXml,
  wdaSourceExclusions,
  type SnapshotProjection,
  type Control,
  type LabelEvidence,
} from './snapshot.js';
import {controlLocator, verifyTarget} from './tap-locator.js';

export const locatorMode = z.union([z.boolean(), z.literal('identifier')]).optional();
async function checkActiveApp(driver: AgentDriver['driver'], bundleId: string) {
  const app = await adapterFor(driver).execute('mobile: activeAppInfo', {});
  if (!app || typeof app !== 'object' || !('bundleId' in app) || app.bundleId !== bundleId) {
    throw new Error('Cannot confirm the active iOS app for display observation');
  }
}

const actionLabelWaits = [180, 360];
const snapshotLabelWaits = [2500];

export const scrollOptions = z.object({
  direction: z.enum(['up', 'down', 'left', 'right']).describe('Direction to reveal, opposite the swipe.'),
  anchorRef: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('Left/right: swipe within the visible bounds of a wide card ref.'),
  includeLocator: locatorMode.describe('Check anchorLocator by label (true) or identifier before the first swipe.'),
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

export type ScrollRequest = z.infer<typeof scrollOptions>;

export function validateScroll(scroll: ScrollRequest, anchor: Control | undefined) {
  if (scroll.anchorRef !== undefined && (!anchor || (scroll.direction !== 'left' && scroll.direction !== 'right'))) {
    return 'Use a current anchorRef with left or right scrolling.';
  }
  if (scroll.includeLocator && !anchor) {
    return 'includeLocator requires a horizontal anchorRef.';
  }
  if (scroll.includeGesture && !anchor) {
    return 'includeGesture requires anchorRef for a horizontal swipe.';
  }
  if (scroll.nestedSwipe && (!anchor?.nestedScroll || scroll.untilLabel !== undefined)) {
    return 'nestedSwipe requires an anchorRef inside nested scroll containers and no untilLabel.';
  }
}

export async function readRecoveryScreen(device: AgentDriver, inputRefs: boolean, checkScope: () => Promise<void>) {
  try {
    await checkScope();
    const screen = await screenReader(device, {inputRefs}).readScreen();
    await checkScope();
    // Native readers omit origins for editable or sensitive values, including
    // custom fields. Desktop readers already exclude editable subtrees.
    if (device.desktop || screen.controls.every(({origin}) => origin)) {
      return screen;
    }
  } catch {
    // Retain the original lookup failure if the screen cannot be inspected safely.
  }
}

export function possibleNavigation(before: Snapshot, after: Screen) {
  // A changed element ID or a single missing row does not establish navigation.
  if (before.controls.length < 2 || after.controls.length < 2) {
    return false;
  }
  const labels = new Set(before.controls.map((c) => c.row[1]));
  return after.controls.every((c) => !labels.has(c.row[1]));
}

function mayBeTransitioning(before: Screen, after: Screen) {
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
  return (
    screen.matchedLabel?.value === label ||
    screen.staticText?.has(label) ||
    screen.controls.some((c) => c.row[1] === label && !c.webViewEdgeSliver)
  );
}

async function readUntilSettled(
  readScreen: () => Promise<Screen>,
  checkScope: () => Promise<void>,
  {baseline, beforeTap = baseline, untilLabel, lastAction, projection}: ReadOptions,
  uiautomator2: boolean,
) {
  const prior = projection?.options.changedFrom;
  const start = prior === undefined ? 0 : performance.now();
  let screen = await readScreen();
  // A specific label replaces the UiAutomator2 tap heuristic. Never replay steps.
  const readAgain = async (wait: number) => {
    await delay(wait);
    await checkScope();
    return readScreen();
  };
  if (projection && prior !== undefined) {
    // Include driver time in the early waits. Keep the full final confirmation gap.
    for (const offset of [120, 360]) {
      await readAgain(Math.max(0, start + offset - performance.now()));
    }
    const previous = projection.requestedText;
    screen = await readAgain(480);
    if (previous === prior || previous !== projection.requestedText) {
      projection.requestedText = undefined;
    }
    return {screen};
  }
  // tvOS can expose destination rows before focus settles. Only repeat the read.
  if (lastAction === 'tap' && !untilLabel) {
    for (const wait of actionLabelWaits) {
      if (screen.focused !== null) {
        break;
      }
      screen = await readAgain(wait);
    }
  }
  if (!untilLabel) {
    if (uiautomator2 && lastAction === 'tap' && beforeTap && mayBeTransitioning(beforeTap, screen)) {
      screen = await readAgain(180);
    }
    return {screen};
  }
  for (const wait of lastAction ? actionLabelWaits : snapshotLabelWaits) {
    if (hasActionLabel(screen, untilLabel)) {
      return {screen, targetReached: true};
    }
    screen = await readAgain(wait);
  }
  return {screen, targetReached: hasActionLabel(screen, untilLabel)};
}

interface ReadOptions {
  locatorTitle?: string;
  watch?: LabelWatch;
  baseline?: Snapshot;
  /** Screen immediately before the last tap, independent of the client diff base. */
  beforeTap?: Screen;
  scroll?: ScrollRequest & {anchor?: Control};
  untilLabel?: string;
  lastAction?: AgentAction['action'];
  inputRefs: boolean;
  projection?: SnapshotProjection;
}

function screenReader(
  device: AgentDriver,
  {untilLabel, inputRefs, projection, watch, scroll, locatorTitle}: ReadOptions,
) {
  const {driver, xcuitest} = device;
  const tvos = xcuitest && String(device.capabilities?.platformName).toLowerCase() === 'tvos';
  const excludedAttributes = xcuitest ? wdaSourceExclusions(inputRefs, tvos) : undefined;
  // Keep source comparisons local to one targeted scroll. Identical rows alone
  // can hide movement through lists with repeated labels.
  let lastRead: {source: unknown; screen: Screen} | undefined;
  let unchanged = 0;
  const readScreen = async (): Promise<Screen> => {
    if (device.desktop) {
      return device.desktop.read();
    }
    const bundleId = projection?.options.bundleId;
    if (bundleId) {
      await checkActiveApp(driver, bundleId);
    }
    const source = xcuitest
      ? await adapterFor(driver).execute('mobile: source', {format: 'json', excludedAttributes})
      : await adapterFor(driver).getPageSource();
    if (bundleId && projection) {
      await checkActiveApp(driver, bundleId);
      projection.inspectIosDisplays(source);
    }
    if (lastRead && isDeepStrictEqual(source, lastRead.source)) {
      unchanged++;
      return lastRead.screen;
    }
    const staticText = new Set<string>();
    const requested = device.uiautomator2 && !scroll && !watch ? untilLabel : undefined;
    const evidence: LabelEvidence = {locatorTitle, requested, watchedLabel: watch?.label, filtered: new Map()};
    const controls = xcuitest
      ? controlsFromWda(source, staticText, inputRefs, evidence)
      : controlsFromXml(source, staticText, projection, evidence);
    const matchedLabel =
      requested && staticText.has(requested) ? {value: requested, source: 'text' as const} : evidence.passive;
    const screen: Screen = {
      controls,
      staticText,
      matchedLabel,
      evidence: evidence.filtered.size
        ? {filtered: evidence.filtered, watchedLabel: evidence.watchedLabel, repeatedRoles: evidence.repeatedRoles}
        : undefined,
    };
    if (tvos) {
      const ref = controls.findIndex((control) => control.focused);
      screen.focused = ref < 0 ? null : ref;
    }
    if (scroll?.untilLabel) {
      unchanged = 0;
      lastRead = {source, screen};
    }
    return screen;
  };
  return {
    readScreen,
    get unchanged() {
      return unchanged;
    },
  };
}

export interface Observation {
  screen: Screen;
  scrolls?: number;
  targetReached?: boolean;
  gesture?: string;
  anchorLocator?: Awaited<ReturnType<typeof verifyTarget>>;
  observation?: Awaited<ReturnType<typeof watchLabel>>['observation'];
}

export async function readObservation(
  device: AgentDriver,
  checkScope: () => Promise<void>,
  progress: {stage: string},
  options: ReadOptions,
): Promise<Observation> {
  const {driver, xcuitest, uiautomator2} = device;
  const {scroll, watch, baseline} = options;
  const reader = screenReader(device, options);
  const {readScreen} = reader;
  if (watch) {
    return watchLabel(watch, baseline, readScreen, checkScope);
  }
  if (!scroll) {
    return readUntilSettled(readScreen, checkScope, options, uiautomator2);
  }

  // Check a targeted scroll against the live screen before moving.
  let screen: Screen = scroll.untilLabel ? await readScreen() : {controls: []};
  let scrolls = 0;
  let gesture: string | undefined;
  let anchorLocator: Observation['anchorLocator'];
  // The original card can leave the viewport after the first swipe.
  let swipe: Awaited<ReturnType<typeof prepareHorizontalSwipe>> | undefined;
  const limit = scroll.untilLabel ? 4 : 1;
  while (scrolls < limit && reader.unchanged < 2 && !hasScrollTarget(screen, scroll)) {
    await checkScope();
    if (scroll.anchor && !swipe && (scroll.direction === 'left' || scroll.direction === 'right')) {
      swipe = await prepareHorizontalSwipe(device, scroll.anchor, scroll.direction, scroll.nestedSwipe);
      if (scroll.includeLocator) {
        await checkScope();
        const candidate = controlLocator(
          device,
          scroll.anchor,
          scroll.includeLocator === 'identifier' ? 'identifier' : 'label',
        );
        anchorLocator = await verifyTarget(device, candidate, swipe.id);
      }
      if (scroll.includeGesture) {
        gesture = swipe.describe();
      }
      await checkScope();
    }
    progress.stage = unknownOutcome('Scroll', ` after ${scrolls} confirmed scrolls`);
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
  // A scroll reports only a miss. An explicit action label reports either outcome.
  const missed = scroll.untilLabel && !hasScrollTarget(screen, scroll);
  return {screen, scrolls, gesture, anchorLocator, targetReached: missed ? false : undefined};
}
