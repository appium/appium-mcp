import {setTimeout as sleep} from 'node:timers/promises';

import type {Rect} from '@appium/types';
import type {ContentResult} from 'fastmcp';

import {adapterFor} from '../../../drivers/adapter.js';
import type {DriverInstance} from '../../../session-store.js';
import {getPlatformName, PLATFORM} from '../../../session-store.js';
import {rethrowUnlessUnsupported} from '../../../utils/webdriver-errors.js';
import {isAIEnabled} from '../../ai/config.js';
import {errorResult, textResult, toolErrorMessage} from '../../tool-response.js';
import type {GestureArgs} from '../schema.js';
import {aiDisabledResult, isAiElementUUID, parseAiElement} from './ai-element.js';
import {visibleRect, clampPointToWindow} from './geometry.js';
import {type ElementOrigin, getGestureRect, measureFromOrigin} from './web-element.js';

type Direction = 'up' | 'down' | 'left' | 'right';
/** With an origin, the coordinates are offsets from the center of that element. */
type Coords = {startX: number; startY: number; endX: number; endY: number; origin?: ElementOrigin};

const SCROLL_DURATION_MS = 800;
const SCROLL_INITIAL_PAUSE_MS = 250;
/** mobile: scroll takes no coordinates; 0.6 matches the 0.2 to 0.8 drag used on Android. */
const IOS_SCREEN_SCROLL_DISTANCE = 0.6;
/** Pointer move duration for programmatic scroll (matches legacy appium_scroll). */
const SCROLL_MOVE_MS = 600;

export type ScreenScrollOptions = {
  direction: Direction;
  distance: number;
  settleAfterRelease?: boolean;
};

/**
 * Swipe in the middle of the window, scaled by `distance` (0.05–1).
 * Used by `appium_gesture` `scroll_to_element`; matches legacy scroll distances.
 */
export async function performScreenScroll(driver: DriverInstance, options: ScreenScrollOptions): Promise<void> {
  const commands = adapterFor(driver);
  if (getPlatformName(driver) === PLATFORM.android) {
    const {width, height} = await commands.getWindowRect();
    const horizontal = options.direction === 'left' || options.direction === 'right';
    const centerX = Math.floor(width / 2);
    const centerY = Math.floor(height / 2);
    const size = horizontal ? width : height;
    const sign = options.direction === 'down' || options.direction === 'right' ? 1 : -1;
    const offset = sign * size * 0.3 * options.distance;
    const start = Math.floor(size / 2 + offset);
    const end = Math.floor(size / 2 - offset);
    const coords = horizontal
      ? {startX: start, startY: centerY, endX: end, endY: centerY}
      : {startX: centerX, startY: start, endX: centerX, endY: end};
    await performW3CDrag(driver, coords, SCROLL_MOVE_MS, options.settleAfterRelease ? 0 : SCROLL_INITIAL_PAUSE_MS);
    // A tap during Android's fling can stop the list instead of activating the row.
    if (options.settleAfterRelease) {
      await sleep(300);
    }
  } else if (getPlatformName(driver) === PLATFORM.ios) {
    await commands.execute('mobile: scroll', {
      direction: options.direction,
      distance: options.distance,
    });
  } else {
    throw new Error(`Unsupported platform: ${getPlatformName(driver)}. Only Android and iOS are supported.`);
  }
}

const SWIPE_SPEED_PROFILES = {
  slow: {duration: 600, initialPause: 250},
  normal: {duration: 300, initialPause: 200},
  fast: {duration: 100, initialPause: 0},
} as const;

export const FLIPPED_DIRECTION: Record<Direction, Direction> = {
  up: 'down',
  down: 'up',
  left: 'right',
  right: 'left',
};

export async function handleScroll(driver: DriverInstance, args: GestureArgs): Promise<ContentResult> {
  try {
    if (isAiElementUUID(args.elementUUID) && !isAIEnabled()) {
      return aiDisabledResult();
    }
    const platform = getPlatformName(driver);
    if (platform === PLATFORM.ios && args.direction && !args.elementUUID) {
      await adapterFor(driver).execute('mobile: scroll', {
        direction: args.direction,
        distance: IOS_SCREEN_SCROLL_DISTANCE,
      });
      return textResult(`Successfully scrolled ${args.direction}.`);
    }

    // Content follows the finger, so a down scroll drags upward to reveal content below.
    const coordsArgs =
      args.direction && (platform === PLATFORM.android || (platform === PLATFORM.ios && args.elementUUID))
        ? {...args, direction: FLIPPED_DIRECTION[args.direction]}
        : args;
    const coordsResult = await resolveCoords(driver, coordsArgs);
    if ('error' in coordsResult) {
      return errorResult(`scroll: ${coordsResult.error}`);
    }
    const coords = coordsResult;
    const duration = args.duration ?? SCROLL_DURATION_MS;

    await performW3CDrag(driver, coords, duration, SCROLL_INITIAL_PAUSE_MS);

    return textResult(
      args.direction
        ? `Successfully scrolled ${args.direction}.`
        : `Successfully scrolled from (${coords.startX}, ${coords.startY}) to (${coords.endX}, ${coords.endY}).`,
    );
  } catch (err) {
    return errorResult(`Failed to scroll. ${toolErrorMessage(err)}`);
  }
}

export async function handleSwipe(driver: DriverInstance, args: GestureArgs): Promise<ContentResult> {
  const commands = adapterFor(driver);
  try {
    if (isAiElementUUID(args.elementUUID) && !isAIEnabled()) {
      return aiDisabledResult();
    }
    const coordsResult = await resolveCoords(driver, args);
    if ('error' in coordsResult) {
      return errorResult(`swipe: ${coordsResult.error}`);
    }
    const coords = coordsResult;
    const speed = args.speed ?? 'normal';
    const profile = SWIPE_SPEED_PROFILES[speed];
    const duration = args.duration ?? profile.duration;
    const initialPause = profile.initialPause;
    const platform = getPlatformName(driver);

    // speed=fast preserves raw-velocity behavior (pull-to-refresh etc.) — skip iOS native paths.
    if (platform === PLATFORM.ios && args.direction && !args.elementUUID && speed !== 'fast') {
      try {
        await commands.execute('mobile: swipe', {direction: args.direction});
      } catch (err) {
        rethrowUnlessUnsupported(err);
        try {
          await commands.execute('mobile: dragFromToForDuration', {
            fromX: coords.startX,
            fromY: coords.startY,
            toX: coords.endX,
            toY: coords.endY,
            duration: duration / 1000,
          });
        } catch (err) {
          rethrowUnlessUnsupported(err);
          await performW3CDrag(driver, coords, duration, initialPause);
        }
      }
    } else {
      await performW3CDrag(driver, coords, duration, initialPause);
    }

    return textResult(
      args.direction
        ? `Successfully swiped ${args.direction} (speed=${speed}).`
        : `Successfully swiped from (${coords.startX}, ${coords.startY}) to (${coords.endX}, ${coords.endY}) (speed=${speed}).`,
    );
  } catch (err) {
    return errorResult(`Failed to swipe. ${toolErrorMessage(err)}`);
  }
}

/**
 * Clip an element rect to the visible window. Used for ai-element targets whose
 * bbox or fallback rect can extend past the screenshot edges.
 */
export function rectVisibleWithinWindow(elementRect: Rect, window: Rect): Rect {
  const visible = visibleRect(elementRect, window);
  if (visible.width > 0 && visible.height > 0) {
    return visible;
  }

  const cx = elementRect.x + elementRect.width / 2;
  const cy = elementRect.y + elementRect.height / 2;
  return {...clampPointToWindow(cx, cy, window), width: 1, height: 1};
}

/** Keep swipe/scroll pointer coords inside the window (inclusive pixel indices). */
export function clampDirectionCoordsToWindow(coords: Coords, window: {width: number; height: number}): Coords {
  const maxX = Math.max(0, window.width - 1);
  const maxY = Math.max(0, window.height - 1);
  return {
    startX: Math.floor(clamp(coords.startX, 0, maxX)),
    startY: Math.floor(clamp(coords.startY, 0, maxY)),
    endX: Math.floor(clamp(coords.endX, 0, maxX)),
    endY: Math.floor(clamp(coords.endY, 0, maxY)),
  };
}

function coordsForDirection(direction: Direction, rect: Rect): Coords {
  const centerX = Math.floor(rect.x + rect.width / 2);
  const centerY = Math.floor(rect.y + rect.height / 2);
  switch (direction) {
    case 'left':
      return {
        startX: Math.floor(rect.x + rect.width * 0.8),
        startY: centerY,
        endX: Math.floor(rect.x + rect.width * 0.2),
        endY: centerY,
      };
    case 'right':
      return {
        startX: Math.floor(rect.x + rect.width * 0.2),
        startY: centerY,
        endX: Math.floor(rect.x + rect.width * 0.8),
        endY: centerY,
      };
    case 'up':
      return {
        startX: centerX,
        startY: Math.floor(rect.y + rect.height * 0.8),
        endX: centerX,
        endY: Math.floor(rect.y + rect.height * 0.2),
      };
    case 'down':
      return {
        startX: centerX,
        startY: Math.floor(rect.y + rect.height * 0.2),
        endX: centerX,
        endY: Math.floor(rect.y + rect.height * 0.8),
      };
  }
}

async function resolveCoords(driver: DriverInstance, args: GestureArgs): Promise<Coords | {error: string}> {
  const commands = adapterFor(driver);
  if (args.direction) {
    if (args.elementUUID) {
      if (!isAiElementUUID(args.elementUUID)) {
        try {
          const {rect, origin} = await getGestureRect(driver, args.elementUUID);
          const coords = coordsForDirection(args.direction, rect);
          const start = measureFromOrigin(coords.startX, coords.startY, rect, origin);
          const end = measureFromOrigin(coords.endX, coords.endY, rect, origin);
          return {startX: start.x, startY: start.y, endX: end.x, endY: end.y, origin};
        } catch (err: unknown) {
          return {error: err instanceof Error ? err.message : String(err)};
        }
      }
      // ai-element UUIDs are coordinate UUIDs, not real element ids; their
      // rect is synthesised from the bbox in the UUID itself rather than
      // fetched from the driver.
      const parsed = parseAiElement(args.elementUUID);
      if ('error' in parsed) {
        return parsed;
      }
      const {rect} = parsed;
      const targetRect: Rect = {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
      };
      const window = await commands.getWindowRect();
      const clippedRect = rectVisibleWithinWindow(targetRect, {
        x: 0,
        y: 0,
        width: window.width,
        height: window.height,
      });
      const coords = coordsForDirection(args.direction, clippedRect);
      return clampDirectionCoordsToWindow(coords, window);
    }
    const window = await commands.getWindowRect();
    return coordsForDirection(args.direction, {
      x: 0,
      y: 0,
      width: window.width,
      height: window.height,
    });
  }

  if (args.x !== undefined && args.y !== undefined && args.endX !== undefined && args.endY !== undefined) {
    return {startX: args.x, startY: args.y, endX: args.endX, endY: args.endY};
  }

  return {
    error: 'Either direction OR custom coordinates (x, y, endX, endY) must be provided.',
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export async function performW3CDrag(
  driver: DriverInstance,
  coords: Coords,
  duration: number,
  initialPause: number,
): Promise<void> {
  const origin = coords.origin ? {origin: coords.origin} : {};
  const actions = [
    {type: 'pointerMove', duration: 0, x: coords.startX, y: coords.startY, ...origin},
    {type: 'pointerDown', button: 0},
    ...(initialPause > 0 ? [{type: 'pause', duration: initialPause}] : []),
    {type: 'pointerMove', duration, x: coords.endX, y: coords.endY, ...origin},
    {type: 'pointerUp', button: 0},
  ];
  await adapterFor(driver).performActions([
    {
      type: 'pointer',
      id: 'finger1',
      parameters: {pointerType: 'touch'},
      actions,
    },
  ]);
}
