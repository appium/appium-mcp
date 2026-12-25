import type {Rect} from '@appium/types';

// Preserve overlap on each axis independently. Pinch and swipe handle empty intersections differently.
export function visibleRect(element: Rect, window: Rect): Rect {
  const left = window.x ?? 0;
  const top = window.y ?? 0;
  const x = Math.max(left, element.x);
  const y = Math.max(top, element.y);
  const right = Math.min(left + window.width, element.x + element.width);
  const bottom = Math.min(top + window.height, element.y + element.height);
  return {x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y)};
}

export function clampPointToWindow(x: number, y: number, window: Rect) {
  const left = window.x ?? 0;
  const top = window.y ?? 0;
  return {
    x: Math.floor(Math.min(left + window.width - 1, Math.max(left, x))),
    y: Math.floor(Math.min(top + window.height - 1, Math.max(top, y))),
  };
}
