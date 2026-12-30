import type {ContentResult} from 'fastmcp';

import {adapterFor} from '../../../drivers/adapter.js';
import type {DriverInstance} from '../../../session-store.js';
import {getPlatformName, PLATFORM} from '../../../session-store.js';
import {rethrowUnlessUnsupported} from '../../../utils/webdriver-errors.js';
import {isAIEnabled} from '../../ai/config.js';
import {errorResult, textResult, textResultWithPrimaryElementId, toolErrorMessage} from '../../tool-response.js';
import type {GestureArgs} from '../schema.js';
import {aiDisabledResult, isAiElementUUID, parseAiElement} from './ai-element.js';
import {type GesturePoint, getElementCenter, isIosWebContext} from './web-element.js';

// AI tokens contain screen coordinates and cannot be passed to WebDriver element commands.
function aiTapCenter(token: string): {x: number; y: number} | ContentResult {
  if (!isAIEnabled()) {
    return aiDisabledResult();
  }
  const parsed = parseAiElement(token);
  return 'error' in parsed ? errorResult(parsed.error) : parsed.center;
}

export async function handleTap(driver: DriverInstance, args: GestureArgs): Promise<ContentResult> {
  const commands = adapterFor(driver);
  try {
    if (args.elementUUID) {
      if (isAiElementUUID(args.elementUUID)) {
        const center = aiTapCenter(args.elementUUID);
        if ('content' in center) {
          return center;
        }
        const {x, y} = center;
        await commands.performActions(w3cTapAt(x, y));
        return textResultWithPrimaryElementId(
          args.elementUUID,
          `Successfully tapped at AI element coordinates (${x}, ${y}).`,
        );
      }
      await commands.elementClick(args.elementUUID);
      return textResultWithPrimaryElementId(
        args.elementUUID,
        `Successfully tapped element ${String(args.elementUUID)}.`,
      );
    }

    if (args.x === undefined || args.y === undefined) {
      return errorResult('tap requires either elementUUID, or both x and y coordinates.');
    }
    await commands.performActions(w3cTapAt(args.x, args.y));
    return textResult(`Successfully tapped at coordinates (${args.x}, ${args.y}).`);
  } catch (err: unknown) {
    return errorResult(`Failed to perform tap. ${toolErrorMessage(err)}`);
  }
}

export async function handleDoubleTap(driver: DriverInstance, args: GestureArgs): Promise<ContentResult> {
  try {
    let point: GesturePoint;

    // The XCUITest native `mobile: doubleTap` recognizer doesn't reliably
    // surface as two distinct touch sequences to React Native (and likely
    // other JS-bridged) gesture handlers. Resolve elements to coordinates
    // and use the same W3C sequence everywhere, verified against vodqa.
    if (args.elementUUID) {
      if (isAiElementUUID(args.elementUUID)) {
        const center = aiTapCenter(args.elementUUID);
        if ('content' in center) {
          return center;
        }
        point = center;
      } else {
        point = await getElementCenter(driver, args.elementUUID);
      }
    } else if (args.x !== undefined && args.y !== undefined) {
      point = {x: args.x, y: args.y};
    } else {
      return errorResult('double_tap requires either elementUUID, or both x and y coordinates.');
    }

    const holdMs = getPlatformName(driver) === PLATFORM.ios ? IOS_DOUBLE_TAP_HOLD_MS : 0;
    await doubleTapAt(driver, point, holdMs);
    return textResult(`Successfully double tapped ${describePoint(point, args.elementUUID)}.`);
  } catch (err: unknown) {
    return errorResult(`Failed to perform double_tap. ${toolErrorMessage(err)}`);
  }
}

/** For native elements outside XCUITest only: `checkScope` rejects a web context, and no press is held. */
export async function doubleTapElement(driver: DriverInstance, id: string, checkScope: () => Promise<void>) {
  const rect = await adapterFor(driver).getElementRect(id);
  await checkScope();
  await doubleTapAt(driver, {x: Math.floor(rect.x + rect.width / 2), y: Math.floor(rect.y + rect.height / 2)});
}

export const DOUBLE_TAP_MOVE_MS = 10;
export const DOUBLE_TAP_GAP_MS = 100;
// Without a hold, a double tap from WebDriverAgent gave no double click in Safari.
// The hold applies to every iOS double tap of this handler, native ones included.
const IOS_DOUBLE_TAP_HOLD_MS = 50;

async function doubleTapAt(driver: DriverInstance, point: GesturePoint, holdMs = 0) {
  const hold = holdMs > 0 ? [{type: 'pause', duration: holdMs}] : [];
  await adapterFor(driver).performActions([
    {
      type: 'pointer',
      id: 'finger1',
      parameters: {pointerType: 'touch'},
      actions: [
        {type: 'pointerMove', duration: DOUBLE_TAP_MOVE_MS, ...point},
        {type: 'pointerDown', button: 0},
        ...hold,
        {type: 'pointerUp', button: 0},
        {type: 'pause', duration: DOUBLE_TAP_GAP_MS},
        {type: 'pointerDown', button: 0},
        ...hold,
        {type: 'pointerUp', button: 0},
      ],
    },
  ]);
}

export const DEFAULT_LONG_PRESS_DURATION_MS = 2000;

export async function handleLongPress(driver: DriverInstance, args: GestureArgs): Promise<ContentResult> {
  const commands = adapterFor(driver);
  try {
    const duration = args.duration ?? DEFAULT_LONG_PRESS_DURATION_MS;
    if (duration < 500 || duration > 10000) {
      return errorResult('long_press duration must be between 500 and 10000 ms.');
    }

    let point: GesturePoint;

    if (args.elementUUID) {
      if (isAiElementUUID(args.elementUUID)) {
        const center = aiTapCenter(args.elementUUID);
        if ('content' in center) {
          return center;
        }
        point = center;
      } else {
        // WebDriverAgent does not know the ids of web elements.
        if (getPlatformName(driver) === PLATFORM.ios && !(await isIosWebContext(driver))) {
          try {
            await commands.execute('mobile: touchAndHold', {
              elementId: args.elementUUID,
              duration: duration / 1000,
            });
            return textResultWithPrimaryElementId(
              args.elementUUID,
              `Successfully long pressed element ${String(args.elementUUID)} for ${duration}ms.`,
            );
          } catch (err) {
            rethrowUnlessUnsupported(err);
          }
        }
        point = await getElementCenter(driver, args.elementUUID);
      }
    } else if (args.x !== undefined && args.y !== undefined) {
      point = {x: args.x, y: args.y};
    } else {
      return errorResult('long_press requires either elementUUID, or both x and y coordinates.');
    }

    await commands.performActions([
      {
        type: 'pointer',
        id: 'finger1',
        parameters: {pointerType: 'touch'},
        actions: [
          {type: 'pointerMove', duration: 0, ...point},
          {type: 'pointerDown', button: 0},
          {type: 'pause', duration},
          {type: 'pointerUp', button: 0},
        ],
      },
    ]);
    return textResult(`Successfully long pressed ${describePoint(point, args.elementUUID)} for ${duration}ms.`);
  } catch (err: unknown) {
    return errorResult(`Failed to perform long_press. ${toolErrorMessage(err)}`);
  }
}

function w3cTapAt(x: number, y: number) {
  return [
    {
      type: 'pointer',
      id: 'finger1',
      parameters: {pointerType: 'touch'},
      actions: [
        {type: 'pointerMove', duration: 0, x, y},
        {type: 'pointerDown', button: 0},
        {type: 'pause', duration: 50},
        {type: 'pointerUp', button: 0},
      ],
    },
  ];
}

function describePoint(point: GesturePoint, elementUUID: string | undefined): string {
  return point.origin ? `element ${elementUUID}` : `at (${point.x}, ${point.y})`;
}
