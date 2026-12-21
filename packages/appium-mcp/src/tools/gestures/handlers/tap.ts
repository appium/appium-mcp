import type {ContentResult} from 'fastmcp';

import {adapterFor} from '../../../drivers/adapter.js';
import type {DriverInstance} from '../../../session-store.js';
import {getPlatformName, PLATFORM} from '../../../session-store.js';
import {isAIEnabled} from '../../ai/config.js';
import {errorResult, textResult, textResultWithPrimaryElementId, toolErrorMessage} from '../../tool-response.js';
import type {GestureArgs} from '../schema.js';
import {aiDisabledResult, isAiElementUUID, parseAiElement} from './ai-element.js';

export async function handleTap(driver: DriverInstance, args: GestureArgs): Promise<ContentResult> {
  const commands = adapterFor(driver);
  try {
    if (args.elementUUID) {
      if (isAiElementUUID(args.elementUUID)) {
        if (!isAIEnabled()) {
          return aiDisabledResult();
        }
        const parsed = parseAiElement(args.elementUUID);
        if ('error' in parsed) {
          return errorResult(parsed.error);
        }
        const {x, y} = parsed.center;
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
    let x: number;
    let y: number;

    // The XCUITest native `mobile: doubleTap` recognizer doesn't reliably
    // surface as two distinct touch sequences to React Native (and likely
    // other JS-bridged) gesture handlers. Resolve elements to coordinates
    // and use the same W3C sequence everywhere, verified against vodqa.
    if (args.elementUUID) {
      if (isAiElementUUID(args.elementUUID)) {
        if (!isAIEnabled()) {
          return aiDisabledResult();
        }
        const parsed = parseAiElement(args.elementUUID);
        if ('error' in parsed) {
          return errorResult(parsed.error);
        }
        // ai-element UUIDs are coordinates, not real element ids — use W3C
        // double-tap at the parsed centre (same as main for real elements).
        ({x, y} = parsed.center);
      } else {
        const coords = await resolveCoordsFromElement(driver, args.elementUUID);
        x = coords.x;
        y = coords.y;
      }
    } else if (args.x !== undefined && args.y !== undefined) {
      x = args.x;
      y = args.y;
    } else {
      return errorResult('double_tap requires either elementUUID, or both x and y coordinates.');
    }

    await doubleTapAt(driver, x, y);
    return textResult(`Successfully double tapped at (${x}, ${y}).`);
  } catch (err: unknown) {
    return errorResult(`Failed to perform double_tap. ${toolErrorMessage(err)}`);
  }
}

export async function doubleTapElement(driver: DriverInstance, id: string, checkScope: () => Promise<void>) {
  const {x, y} = await resolveCoordsFromElement(driver, id);
  await checkScope();
  await doubleTapAt(driver, x, y);
}

async function doubleTapAt(driver: DriverInstance, x: number, y: number) {
  await adapterFor(driver).performActions([
    {
      type: 'pointer',
      id: 'finger1',
      parameters: {pointerType: 'touch'},
      actions: [
        {type: 'pointerMove', duration: 10, x, y},
        {type: 'pointerDown', button: 0},
        {type: 'pointerUp', button: 0},
        {type: 'pause', duration: 100},
        {type: 'pointerDown', button: 0},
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

    let x: number;
    let y: number;

    if (args.elementUUID) {
      if (isAiElementUUID(args.elementUUID)) {
        if (!isAIEnabled()) {
          return aiDisabledResult();
        }
        const parsed = parseAiElement(args.elementUUID);
        if ('error' in parsed) {
          return errorResult(parsed.error);
        }
        // ai-element UUIDs are coordinates, not real element ids — skip the
        // iOS `mobile: touchAndHold` fast-path and long-press at the parsed centre.
        ({x, y} = parsed.center);
      } else {
        const platform = getPlatformName(driver);
        if (platform === PLATFORM.ios) {
          try {
            await commands.execute('mobile: touchAndHold', {
              elementId: args.elementUUID,
              duration: duration / 1000,
            });
            return textResultWithPrimaryElementId(
              args.elementUUID,
              `Successfully long pressed element ${String(args.elementUUID)} for ${duration}ms.`,
            );
          } catch {
            // fall through to W3C Actions fallback
          }
        }
        const coords = await resolveCoordsFromElement(driver, args.elementUUID);
        x = coords.x;
        y = coords.y;
      }
    } else if (args.x !== undefined && args.y !== undefined) {
      x = args.x;
      y = args.y;
    } else {
      return errorResult('long_press requires either elementUUID, or both x and y coordinates.');
    }

    await commands.performActions([
      {
        type: 'pointer',
        id: 'finger1',
        parameters: {pointerType: 'touch'},
        actions: [
          {type: 'pointerMove', duration: 0, x, y},
          {type: 'pointerDown', button: 0},
          {type: 'pause', duration},
          {type: 'pointerUp', button: 0},
        ],
      },
    ]);
    return textResult(`Successfully long pressed at (${x}, ${y}) for ${duration}ms.`);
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

async function resolveCoordsFromElement(driver: DriverInstance, elementUUID: string): Promise<{x: number; y: number}> {
  const rect = await adapterFor(driver).getElementRect(elementUUID);
  return {
    x: Math.floor(rect.x + rect.width / 2),
    y: Math.floor(rect.y + rect.height / 2),
  };
}
