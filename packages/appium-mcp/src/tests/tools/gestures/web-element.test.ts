import {beforeEach, describe, expect, jest, test} from '@jest/globals';
import type {FastMCP} from 'fastmcp';

import type {DriverAdapter} from '../../../drivers/types.js';

jest.unstable_mockModule('../../../session-store', () => ({
  getDriver: jest.fn(() => ({})),
  getPlatformName: jest.fn(),
  PLATFORM: {ios: 'iOS', android: 'Android'},
}));

let context = 'WEBVIEW_1';
const commands = {
  execute: jest.fn<DriverAdapter['execute']>(),
  getCapabilities: () => ({'appium:automationName': 'XCUITest'}),
  getCurrentContext: async () => context,
  getElementRect: jest.fn<DriverAdapter['getElementRect']>(),
  getWindowRect: jest.fn<DriverAdapter['getWindowRect']>(),
  performActions: jest.fn<DriverAdapter['performActions']>(),
};
jest.unstable_mockModule('../../../drivers/adapter.js', () => ({adapterFor: () => commands}));
jest.unstable_mockModule('../../../tools/ai/config', () => ({isAIEnabled: jest.fn(() => false)}));

const {execute, getElementRect, getWindowRect, performActions} = commands;
const {getPlatformName} = await import('../../../session-store.js');
const {default: dragAndDrop} = await import('../../../tools/gestures/drag-and-drop.js');
const {handlePinchZoom} = await import('../../../tools/gestures/handlers/pinch.js');
const {handleScroll, handleSwipe} = await import('../../../tools/gestures/handlers/swipe-scroll.js');
const {handleDoubleTap, handleLongPress} = await import('../../../tools/gestures/handlers/tap.js');

const addTool = jest.fn();
dragAndDrop({addTool} as unknown as FastMCP);
const drag = (addTool.mock.calls[0][0] as {execute(args: object): Promise<{isError?: boolean}>}).execute;

const origin = (id: string) => ({'element-6066-11e4-a52e-4f735466cecf': id});
const gesture = (action: string, extra: object = {}) => ({action, elementUUID: 'el', maxScrollAttempts: 1, ...extra});
// Pointer moves of every finger in the last performActions call.
const moves = () =>
  (performActions.mock.calls[performActions.mock.calls.length - 1][0] as Array<{actions: Array<{type: string}>}>).map(
    ({actions}) =>
      actions
        .filter(({type}) => type === 'pointerMove')
        .map((move) => {
          const {x, y, origin} = move as {x: number; y: number; origin?: unknown; type: string};
          return {x, y, origin};
        }),
  );

beforeEach(() => {
  jest.clearAllMocks();
  context = 'WEBVIEW_1';
  jest.mocked(getPlatformName).mockReturnValue('iOS');
  // The viewport of the page in CSS pixels. It is smaller than the screen, which also holds the browser bars.
  getWindowRect.mockResolvedValue({x: 0, y: 0, width: 400, height: 700});
  getElementRect.mockResolvedValue({x: 100, y: 200, width: 200, height: 100});
});

describe('element gestures on an iOS web page', () => {
  test('double tap and long press start from the element, not from its page coordinates', async () => {
    expect((await handleDoubleTap({} as never, gesture('double_tap') as never)).isError).toBeFalsy();
    expect(moves()).toEqual([[{x: 0, y: 0, origin: origin('el')}]]);

    expect((await handleLongPress({} as never, gesture('long_press') as never)).isError).toBeFalsy();
    expect(moves()).toEqual([[{x: 0, y: 0, origin: origin('el')}]]);
    // WebDriverAgent cannot resolve the id of a web element.
    expect(execute).not.toHaveBeenCalled();
  });

  test('drag and drop moves from the source element to the target element', async () => {
    const result = await drag({sourceElementUUID: 'from', targetElementUUID: 'to'});
    expect(result.isError).toBeFalsy();
    expect(moves()).toEqual([
      [
        {x: 0, y: 0, origin: origin('from')},
        {x: 0, y: 0, origin: origin('to')},
      ],
    ]);
  });

  test.each([
    ['scroll', handleScroll, 'down', {x: 0, y: 30}, {x: 0, y: -30}],
    ['swipe', handleSwipe, 'left', {x: 60, y: 0}, {x: -60, y: 0}],
  ] as const)('%s stays inside the element', async (action, handle, direction, start, end) => {
    expect((await handle({} as never, gesture(action, {direction}) as never)).isError).toBeFalsy();
    expect(moves()).toEqual([
      [
        {...start, origin: origin('el')},
        {...end, origin: origin('el')},
      ],
    ]);
  });

  test('offsets are measured from the center of the visible part', async () => {
    // Only the top 40 px are inside the viewport, and the driver uses the center of that part.
    getElementRect.mockResolvedValue({x: 100, y: 660, width: 200, height: 100});
    await handleScroll({} as never, gesture('scroll', {direction: 'up'}) as never);
    expect(moves()).toEqual([
      [
        {x: 0, y: -12, origin: origin('el')},
        {x: 0, y: 12, origin: origin('el')},
      ],
    ]);
  });

  test.each([0.5, 2])('pinch with scale %p uses pointer actions around the element', async (scale) => {
    expect((await handlePinchZoom({} as never, gesture('pinch_zoom', {scale}) as never)).isError).toBeFalsy();
    expect(execute).not.toHaveBeenCalled();
    const [[first, last], [otherFirst, otherLast]] = moves();
    for (const move of [first, last, otherFirst, otherLast]) {
      expect(move).toMatchObject({y: 0, origin: origin('el')});
    }
    expect(first.x).toBe(-otherFirst.x);
    expect(Math.abs(last.x) > Math.abs(first.x)).toBe(scale > 1);
  });

  test.each([
    ['outside the viewport', {x: 100, y: 900, width: 200, height: 100}],
    ['without a size', {x: 100, y: 200, width: 0, height: 100}],
  ])('an element %s is not touched', async (_name, rect) => {
    getElementRect.mockResolvedValue(rect);
    const results = await Promise.all([
      handleDoubleTap({} as never, gesture('double_tap') as never),
      handleLongPress({} as never, gesture('long_press') as never),
      handleSwipe({} as never, gesture('swipe', {direction: 'up'}) as never),
      handlePinchZoom({} as never, gesture('pinch_zoom', {scale: 2}) as never),
      drag({sourceElementUUID: 'from', targetElementUUID: 'to'}),
    ]);
    for (const result of results) {
      expect(result.isError).toBe(true);
    }
    expect(performActions).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  test('coordinates given by the caller are sent unchanged', async () => {
    await handleDoubleTap({} as never, {action: 'double_tap', x: 10, y: 20, maxScrollAttempts: 1});
    expect(moves()).toEqual([[{x: 10, y: 20, origin: undefined}]]);
  });
});

test.each([
  ['iOS', ['pointerMove', 'pointerDown', 'pause', 'pointerUp', 'pause', 'pointerDown', 'pause', 'pointerUp']],
  ['Android', ['pointerMove', 'pointerDown', 'pointerUp', 'pause', 'pointerDown', 'pointerUp']],
])('double tap holds each press on iOS only (%s)', async (platform, expected) => {
  context = 'NATIVE_APP';
  jest.mocked(getPlatformName).mockReturnValue(platform as never);
  await handleDoubleTap({} as never, {action: 'double_tap', x: 10, y: 20, maxScrollAttempts: 1});
  const [{actions}] = performActions.mock.calls[0][0] as Array<{actions: Array<{type: string}>}>;
  expect(actions.map(({type}) => type)).toEqual(expected);
});

describe('element gestures elsewhere keep screen coordinates', () => {
  test('a native iOS element', async () => {
    context = 'NATIVE_APP';
    await handleDoubleTap({} as never, gesture('double_tap') as never);
    expect(moves()).toEqual([[{x: 200, y: 250, origin: undefined}]]);

    await handleLongPress({} as never, gesture('long_press') as never);
    expect(execute).toHaveBeenCalledWith('mobile: touchAndHold', {elementId: 'el', duration: 2});

    await handlePinchZoom({} as never, gesture('pinch_zoom', {scale: 2}) as never);
    expect(execute).toHaveBeenLastCalledWith('mobile: pinch', expect.objectContaining({elementId: 'el'}));
  });

  test('an Android web element', async () => {
    jest.mocked(getPlatformName).mockReturnValue('Android');
    await handleLongPress({} as never, gesture('long_press') as never);
    expect(moves()).toEqual([[{x: 200, y: 250, origin: undefined}]]);

    // An element below the screen is still the driver's to reject.
    getElementRect.mockResolvedValue({x: 100, y: 900, width: 200, height: 100});
    await handleDoubleTap({} as never, gesture('double_tap') as never);
    expect(moves()).toEqual([[{x: 200, y: 950, origin: undefined}]]);
  });
});
