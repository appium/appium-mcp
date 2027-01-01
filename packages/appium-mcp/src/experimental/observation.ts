import {stringifyToolJson} from '../utils/secret-masking.js';
import type {Control, LabelEvidence} from './snapshot.js';

export interface Screen {
  /** tvOS ref after filtering, or null when focus has no corresponding row. */
  focused?: number | null;
  /** Android status evidence independent of the compact text budget. */
  matchedLabel?: {value: string; source: 'text' | 'content-desc'};
  controls: Control[];
  staticText?: ReadonlySet<string>;
  evidence?: LabelEvidence;
}

export interface Snapshot extends Screen {
  id: string;
  windowHandle?: string;
}

// Selectors and label origins can change without changing the compact UI.
export function sameRow(a: Control['row'] | undefined, b: Control['row'] | undefined) {
  return a?.[0] === b?.[0] && a?.[1] === b?.[1] && a?.[2] === b?.[2];
}

export interface SnapshotFields {
  focused?: number | null;
  matchedLabel?: Screen['matchedLabel'];
  scrolls?: number;
  gesture?: string;
  gestures?: Record<string, string>;
  targetReached?: boolean;
  completed?: number;
  /** Reason a label path stopped before dispatching the next tap. */
  stopped?: string;
  text?: string[];
}

export function snapshotResponse(
  snapshot: string,
  controls: Control[],
  previous: Snapshot | undefined,
  fields: SnapshotFields,
) {
  const rows = controls.map((control) => control.row);
  const full = () => stringifyToolJson({snapshot, rows, ...fields});
  if (!previous) {
    return full();
  }
  const updates = rows.flatMap((row, index) => (sameRow(previous.controls[index]?.row, row) ? [] : [[index, row]]));
  const diff = stringifyToolJson({snapshot, base: previous.id, length: rows.length, updates, ...fields});
  const replacement = full();
  return Buffer.byteLength(replacement) <= Buffer.byteLength(diff) ? replacement : diff;
}

export function screenText(screen: Screen, previous?: Screen): {text?: string[]} {
  if (!screen.staticText) {
    return {};
  }
  const text: string[] = [];
  for (const label of screen.staticText) {
    if (!previous?.staticText?.has(label)) {
      text.push(label);
      if (text.length === 3) {
        break;
      }
    }
  }
  return text.length ? {text} : {};
}
