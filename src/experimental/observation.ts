import type {Control} from './snapshot.js';

export interface Screen {
  controls: Control[];
  staticText?: ReadonlySet<string>;
}

export interface Snapshot extends Screen {
  id: string;
}

export function snapshotResponse(
  snapshot: string,
  controls: Control[],
  previous: Snapshot | undefined,
  adaptive: boolean,
  progress: {scrolls?: number; completed?: number; text?: string[]},
) {
  const rows = controls.map((control) => control.row);
  const full = () => JSON.stringify({snapshot, rows, ...progress});
  if (!previous) {
    return full();
  }
  const updates = rows.flatMap((row, index) => {
    const old = previous.controls[index]?.row;
    return old && old[0] === row[0] && old[1] === row[1] && old[2] === row[2] ? [] : [[index, row]];
  });
  const diff = JSON.stringify({snapshot, base: previous.id, length: rows.length, updates, ...progress});
  if (!adaptive) {
    return diff;
  }
  const replacement = full();
  return Buffer.byteLength(replacement) <= Buffer.byteLength(diff) ? replacement : diff;
}

export function newScreenText(screen: Screen, previous: Snapshot | undefined): {text?: string[]} {
  if (!screen.staticText || !previous?.staticText) {
    return {};
  }
  const text: string[] = [];
  for (const label of screen.staticText) {
    if (!previous.staticText.has(label)) {
      text.push(label);
      if (text.length === 3) {
        break;
      }
    }
  }
  return text.length ? {text} : {};
}
