import type {Control} from './snapshot.js';

export interface Snapshot {
  id: string;
  controls: Control[];
}

export function snapshotResponse(
  snapshot: string,
  controls: Control[],
  previous: Snapshot | undefined,
  adaptive: boolean,
  progress: {scrolls?: number; completed?: number},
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
