import {setTimeout as delay} from 'node:timers/promises';

import {z} from 'zod';

import type {Screen} from './observation.js';

export const defaultWatchMs = 1500;

export const watch = z
  .strictObject({
    label: z.string().min(1).max(96),
    until: z.enum(['present', 'appeared', 'gone', 'checked', 'unchecked', 'actionable']).optional(),
    ms: z.number().int().min(0).max(5000).optional(),
  })
  .optional()
  .describe(
    'Sample one exact label (default 1500 ms, 0 = inspect once). checked/unchecked need [role,label,boolean]. For [Button,label] confirmation text use untilLabel alone. appeared/gone need a transition. actionable = unique ref. Omit until for history. No WebView.',
  );

export type LabelWatch = NonNullable<z.infer<typeof watch>>;

function stateOf({controls, staticText, evidence}: Screen, label: string) {
  const matches = controls.filter((c) => c.row[1] === label && !c.webViewEdgeSliver);
  const filtered = evidence?.filtered.get(label);
  if (matches.length > 1 || (matches.length && filtered)) {
    return 'ambiguous';
  }
  if (filtered) {
    return filtered;
  }
  const control = matches[0];
  if (!control) {
    return staticText?.has(label) ? 'present' : 'absent';
  }
  if (control.row[2] !== undefined) {
    return control.row[2] ? 'checked' : 'unchecked';
  }
  return 'actionable';
}

type State = ReturnType<typeof stateOf>;

function reached(goal: LabelWatch['until'], state: State, prior?: State) {
  switch (goal) {
    case 'appeared':
      // A filtered match alone does not establish an appearance.
      return prior === 'absent' && state !== 'absent' && state !== 'disabled' && state !== 'ambiguous';
    case 'gone':
      return prior !== undefined && prior !== 'absent' && state === 'absent';
    case 'present':
      return state !== 'absent';
    case 'actionable':
      return state === 'actionable' || state === 'checked' || state === 'unchecked';
    default:
      return state === goal;
  }
}

const maxReads = 12;

// Bound both elapsed polling time and driver calls. An in-flight source read may finish later.
export async function watchLabel(
  {label, until, ms = defaultWatchMs}: LabelWatch,
  baseline: Screen | undefined,
  read: () => Promise<Screen>,
  checkScope: () => Promise<void>,
) {
  const before = baseline && stateOf(baseline, label);
  const transitions: [number, State][] = [];
  const start = performance.now();
  const deadline = start + ms;
  const interval = Math.ceil(ms / (maxReads - 1));
  let previous: State | undefined = before;
  let targetReached = false;
  let screen = await read();
  for (let count = 1; ; count++) {
    const sampled = performance.now();
    // Keep the latest refs, but do not count a late response as proof.
    // Zero is an immediate inspection, not a deadline for the first read.
    if (ms && sampled > deadline) {
      break;
    }
    const state = stateOf(screen, label);
    if (count === 1 || previous !== state) {
      transitions.push([Math.round(sampled - start), state]);
    }
    targetReached = reached(until, state, previous);
    if (targetReached || sampled >= deadline || count === maxReads) {
      break;
    }
    previous = state;
    await delay(Math.min(deadline - sampled, interval));
    if (performance.now() >= deadline) {
      break;
    }
    await checkScope();
    if (performance.now() >= deadline) {
      break;
    }
    screen = await read();
  }
  const elapsedMs = Math.round(performance.now() - start);
  return {screen, observation: {before, transitions, elapsedMs, ...(until ? {targetReached} : {})}};
}
