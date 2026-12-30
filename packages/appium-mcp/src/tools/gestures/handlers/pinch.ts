import type {Rect} from '@appium/types';
import type {ContentResult} from 'fastmcp';

import {adapterFor} from '../../../drivers/adapter.js';
import type {DriverInstance} from '../../../session-store.js';
import {getPlatformName, PLATFORM} from '../../../session-store.js';
import {isAIEnabled} from '../../ai/config.js';
import {errorResult, textResult, toolErrorMessage} from '../../tool-response.js';
import type {GestureArgs} from '../schema.js';
import {aiDisabledResult, isAiElementUUID, parseAiElement} from './ai-element.js';
import {visibleRect, clampPointToWindow} from './geometry.js';
import {type ElementOrigin, getGestureRect} from './web-element.js';

const DEFAULT_VELOCITY = 2.2;
const DEFAULT_PINCH_SPREAD_RATIO = 0.3;
const MIN_ELEMENT_PINCH_SPREAD_RATIO = 0.15;

type PinchTarget = {
  cx: number;
  cy: number;
  spread: number;
  spreadY?: number;
  /** Measure the fingers from the center of this element instead of from (cx, cy). */
  origin?: ElementOrigin;
};

export function resolveElementPinchTarget(elementRect: Rect, windowRect: Rect): PinchTarget {
  const visible = visibleRect(elementRect, windowRect);
  const {x: cx, y: cy} = clampPointToWindow(
    visible.width > 0 ? visible.x + visible.width / 2 : elementRect.x + elementRect.width / 2,
    visible.height > 0 ? visible.y + visible.height / 2 : elementRect.y + elementRect.height / 2,
    windowRect,
  );
  const windowBase = Math.min(windowRect.width, windowRect.height);
  const elementBase = Math.min(elementRect.width, elementRect.height);
  const desired = Math.max(
    Math.floor(elementBase * DEFAULT_PINCH_SPREAD_RATIO),
    Math.floor(windowBase * MIN_ELEMENT_PINCH_SPREAD_RATIO),
  );
  const cappedDesired = Math.min(desired, Math.floor(windowBase * DEFAULT_PINCH_SPREAD_RATIO));

  return {
    cx,
    cy,
    spread: Math.min(cappedDesired, maxSpreadForCenter(cx, cy, windowRect)),
  };
}

export function pinchDurationMs(velocity = DEFAULT_VELOCITY) {
  return Math.floor((1 / Math.abs(velocity)) * 1000);
}

export function buildPinchActions(
  {cx, cy, spread, spreadY = 0, origin}: PinchTarget,
  scale: number,
  velocity = DEFAULT_VELOCITY,
) {
  const radii = (radius: number) => {
    const inner = radius === 0 ? 0 : Math.max(1, Math.floor(scale < 1 ? radius * scale : radius / scale));
    return scale < 1 ? [radius, inner] : [inner, radius];
  };
  const [start, end] = radii(spread);
  const [startY, endY] = radii(spreadY);
  const duration = pinchDurationMs(velocity);
  const [x, y, from] = origin ? [0, 0, {origin}] : [cx, cy, {}];
  return [-1, 1].map((side, index) => ({
    type: 'pointer',
    id: `finger${index + 1}`,
    parameters: {pointerType: 'touch'},
    actions: [
      {type: 'pointerMove', duration: 0, x: x + side * start, y: y + side * startY, ...from},
      {type: 'pointerDown', button: 0},
      {type: 'pointerMove', duration, x: x + side * end, y: y + side * endY, ...from},
      {type: 'pointerUp', button: 0},
    ],
  }));
}

export async function handlePinchZoom(driver: DriverInstance, args: GestureArgs): Promise<ContentResult> {
  const commands = adapterFor(driver);
  if (args.scale === undefined) {
    return errorResult('pinch_zoom requires a scale value (e.g. 0.5 to zoom out, 2.0 to zoom in).');
  }
  const scale = args.scale;
  const velocity = args.velocity ?? DEFAULT_VELOCITY;

  if (!args.elementUUID && (args.x !== undefined) !== (args.y !== undefined)) {
    return errorResult('pinch_zoom requires both x and y when using custom coordinates.');
  }
  const useCustomCoords = !args.elementUUID && args.x !== undefined && args.y !== undefined;
  // ai-element UUIDs are coordinate UUIDs, not real element ids: drive the
  // gesture from the bbox and skip the iOS/Android native paths that need
  // a real `elementId`.
  const isAiUUID = isAiElementUUID(args.elementUUID);
  if (isAiUUID && !isAIEnabled()) {
    return aiDisabledResult();
  }
  const useCoordPath = useCustomCoords || isAiUUID;

  try {
    const platform = getPlatformName(driver);

    let cx: number;
    let cy: number;
    let spread: number;
    let origin: ElementOrigin | undefined;
    const windowRect = await commands.getWindowRect();

    if (args.elementUUID && !isAiUUID) {
      const target = await getGestureRect(driver, args.elementUUID);
      origin = target.origin;
      // The rect of a web element is measured from the top left of the page viewport.
      const bounds = origin ? {...windowRect, x: 0, y: 0} : windowRect;
      ({cx, cy, spread} = resolveElementPinchTarget(target.rect, bounds));
    } else if (args.elementUUID) {
      const parsed = parseAiElement(args.elementUUID);
      if ('error' in parsed) {
        return errorResult(parsed.error);
      }
      ({cx, cy, spread} = resolveElementPinchTarget(parsed.rect, windowRect));
    } else if (args.x !== undefined && args.y !== undefined) {
      const target = resolveCoordinatePinchTarget(args.x, args.y, windowRect);
      if (typeof target === 'string') {
        return errorResult(target);
      }
      ({cx, cy, spread} = target);
    } else {
      ({cx, cy, spread} = resolveWindowPinchTarget(windowRect));
    }

    if (scale < 1 || origin) {
      // WebDriverAgent does not know the ids of web elements, so `mobile: pinch` cannot take one.
      await commands.performActions(buildPinchActions({cx, cy, spread, origin}, scale, velocity));
    } else if (useCoordPath && platform === PLATFORM.android) {
      // Zoom in at a coordinate-driven center on Android: use the native
      // pinchOpenGesture with a region centered at (cx, cy). spread is
      // pre-clamped so the region fits within the window. Also covers
      // ai-element UUIDs, whose synthetic rect is used to pick the region.
      const percent = Math.min(0.99, 1 - 1 / scale);
      await commands.execute('mobile: pinchOpenGesture', {
        left: cx - spread,
        top: cy - spread,
        width: 2 * spread,
        height: 2 * spread,
        percent,
      });
    } else if (useCoordPath) {
      await commands.performActions(buildPinchActions({cx, cy, spread}, scale, velocity));
    } else if (platform === PLATFORM.ios) {
      const params: Record<string, unknown> = {
        scale,
        velocity: Math.abs(velocity),
      };
      if (args.elementUUID) {
        params.elementId = args.elementUUID;
      }
      await commands.execute('mobile: pinch', params);
    } else if (platform === PLATFORM.android) {
      // Convert scale factor to percent (0-1) for pinchOpenGesture.
      // scale=2 -> 0.5, scale=4 -> 0.75, scale=10 -> 0.9. Capped at 0.99.
      const percent = Math.min(0.99, 1 - 1 / scale);
      const params: Record<string, unknown> = {percent};
      if (args.elementUUID) {
        params.elementId = args.elementUUID;
      } else {
        params.left = windowRect.x ?? 0;
        params.top = windowRect.y ?? 0;
        params.width = windowRect.width;
        params.height = windowRect.height;
      }
      await commands.execute('mobile: pinchOpenGesture', params);
    } else {
      return errorResult(`pinch_zoom is not supported on platform '${platform}'. Supported: iOS, Android.`);
    }

    const direction = scale < 1 ? 'out' : 'in';
    const target = isAiUUID
      ? `AI element coordinates (${cx}, ${cy})`
      : args.elementUUID
        ? `element ${args.elementUUID}`
        : useCustomCoords
          ? `coordinates (${cx}, ${cy})`
          : 'screen';
    return textResult(`Successfully pinched ${direction} (scale=${scale}) on ${target}.`);
  } catch (err) {
    return errorResult(`Failed to perform pinch_zoom. ${toolErrorMessage(err)}`);
  }
}

function maxSpreadForCenter(cx: number, cy: number, windowRect: Rect): number {
  const left = windowRect.x ?? 0;
  const top = windowRect.y ?? 0;
  const right = left + windowRect.width - 1;
  const bottom = top + windowRect.height - 1;

  return Math.max(1, Math.min(cx - left, right - cx, cy - top, bottom - cy));
}

function resolveWindowPinchTarget(windowRect: Rect): PinchTarget {
  const cx = Math.floor((windowRect.x ?? 0) + windowRect.width / 2);
  const cy = Math.floor((windowRect.y ?? 0) + windowRect.height / 2);

  return {
    cx,
    cy,
    spread: Math.floor(Math.min(windowRect.width, windowRect.height) * DEFAULT_PINCH_SPREAD_RATIO),
  };
}

function resolveCoordinatePinchTarget(x: number, y: number, windowRect: Rect): PinchTarget | string {
  const left = windowRect.x ?? 0;
  const top = windowRect.y ?? 0;
  const right = left + windowRect.width;
  const bottom = top + windowRect.height;

  if (x < left || x >= right || y < top || y >= bottom) {
    return `pinch_zoom coordinates (${x}, ${y}) are outside window bounds (${windowRect.width}x${windowRect.height}).`;
  }

  const desired = Math.floor(Math.min(windowRect.width, windowRect.height) * DEFAULT_PINCH_SPREAD_RATIO);

  return {
    cx: x,
    cy: y,
    spread: Math.min(desired, maxSpreadForCenter(x, y, windowRect)),
  };
}
