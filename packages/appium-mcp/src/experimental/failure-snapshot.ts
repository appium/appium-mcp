import {screenText, type Screen} from './observation.js';
import {AndroidSnapshotAttributes, controlTarget, type Control} from './snapshot.js';

export function clip(value: string) {
  if (value.length <= 96) {
    return value;
  }
  // Avoid cutting a surrogate pair in a long UI string.
  const end = /[\uD800-\uDBFF]/u.test(value[94]) ? 94 : 95;
  return value.slice(0, end) + '…';
}

export function row(control?: Control, saved = false) {
  if (!control) {
    return null;
  }
  const [role, label, checked] = control.row;
  // A compact input row can carry its current value. Never save that label.
  if (saved && !control.origin) {
    return [clip(role), ''];
  }
  return [clip(role), clip(label), ...(checked === undefined ? [] : [checked])];
}

type Target = {
  ref?: number;
  labelSource: string;
  locator: {strategy: string; selector: string} | null;
  enabled?: boolean;
};

// Count identifiers during the existing XML walk. Disabled buttons are evidence,
// never live controls. Do not retain XML, element handles or action selectors.
export class FailureAttributes {
  private readonly counts = new Map<string, number>();
  private readonly disabled = new Set<string>();
  readonly projection = new AndroidSnapshotAttributes(['resource-id'], (attr, role) => {
    for (const key of ['content-desc', 'resource-id']) {
      const value = attr(key);
      if (value && value.length <= 96) {
        const id = key + ':' + value;
        this.counts.set(id, (this.counts.get(id) ?? 0) + 1);
      }
    }
    const label = attr('content-desc');
    if (
      label &&
      label.trim() &&
      label.length <= 96 &&
      !/[\p{Cc}\p{Cs}]/u.test(label) &&
      role === 'android.widget.Button' &&
      attr('enabled') === 'false' &&
      attr('displayed') === 'true' &&
      attr('password') !== 'true' &&
      attr('editable') !== 'true'
    ) {
      this.disabled.add(label);
    }
  });

  freeze(screen: Screen, includeText: boolean) {
    const targets = new Map<string, Target | null>();
    const add = (label: string, hit: Target | null) => {
      targets.set(label, targets.has(label) ? null : hit);
    };
    const rows = screen.controls.map((control, ref) => {
      const hit = controlTarget(control, ref);
      const key = hit?.labelSource;
      const ambiguous =
        hit?.locator &&
        (key === 'resource-id' || key === 'content-desc') &&
        (this.counts.get(key + ':' + hit.locator.selector) ?? 0) > 1;
      if (hit && control.row[1].length <= 96) {
        add(control.row[1], ambiguous ? null : hit);
      }
      return row(control, true);
    });
    const text = includeText ? (screenText(screen).text ?? []) : [];
    const {textAttributes} = this.projection.project([], text);
    for (const [i, label] of text.entries()) {
      const id = textAttributes?.[i]?.['resource-id'];
      add(
        label,
        typeof id === 'string' && !/[\p{Cc}\p{Cs}]/u.test(id) && this.counts.get('resource-id:' + id) === 1
          ? {labelSource: 'text', locator: {strategy: 'id', selector: id}}
          : null,
      );
    }
    const disabled = [...this.disabled];
    for (const label of disabled) {
      add(
        label,
        this.counts.get('content-desc:' + label) === 1
          ? {labelSource: 'content-desc', enabled: false, locator: {strategy: 'accessibility id', selector: label}}
          : null,
      );
    }
    // Match live ambiguity checks without retaining input values as map keys.
    for (const control of screen.controls) {
      if (!control.origin) {
        targets.delete(control.row[1]);
      }
    }
    return {snapshot: {rows, text, disabled}, targets};
  }
}
