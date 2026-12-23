/** Preserve custom string conversions and handle objects without a usable toString. */
export function stringValue(value: unknown): string {
  try {
    return String(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
}
