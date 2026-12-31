import {beforeEach, describe, test, expect, jest} from '@jest/globals';

import type {DriverAdapter} from '../../../drivers/types.js';

const sleep = jest.fn(async (_ms: number) => {});
jest.unstable_mockModule('node:timers/promises', () => ({setTimeout: sleep}));

jest.unstable_mockModule('../../../persistence', () => ({
  isSessionPersistenceEnabled: jest.fn(() => false),
  getPersistenceDir: jest.fn(() => null),
  readPersistedSession: jest.fn(async () => null),
  removePersistedSession: jest.fn(async () => {}),
  writePersistedSession: jest.fn(async () => {}),
}));
jest.unstable_mockModule('../../../session-store', () => ({
  getDriver: jest.fn(),
  getPlatformName: jest.fn(),
  PLATFORM: {ios: 'iOS', android: 'Android'},
  setSession: jest.fn(),
}));

const commands = {
  execute: jest.fn<DriverAdapter['execute']>(),
  getCapabilities: () => ({'appium:automationName': 'XCUITest'}),
  getCurrentContext: async () => 'NATIVE_APP',
  getElementRect: jest.fn<DriverAdapter['getElementRect']>(),
  getWindowRect: jest.fn<DriverAdapter['getWindowRect']>(),
  performActions: jest.fn<DriverAdapter['performActions']>(),
};
jest.unstable_mockModule('../../../drivers/adapter.js', () => ({adapterFor: () => commands}));

jest.unstable_mockModule('../../../tools/ai/config', () => ({
  isAIEnabled: jest.fn(() => false),
}));

const {execute, getElementRect, getWindowRect, performActions} = commands;
const {getPlatformName} = await import('../../../session-store.js');
const {parseAiElement} = await import('../../../tools/gestures/handlers/ai-element.js');
const {resolveElementPinchTarget} = await import('../../../tools/gestures/handlers/pinch.js');
const {handleLongPress} = await import('../../../tools/gestures/handlers/tap.js');
const {clampDirectionCoordsToWindow, handleScroll, handleSwipe, performScreenScroll, rectVisibleWithinWindow} =
  await import('../../../tools/gestures/handlers/swipe-scroll.js');

const PHONE_WINDOW = {x: 0, y: 0, width: 400, height: 800};

describe('iOS gesture fallback', () => {
  const swipe = () => handleSwipe({} as never, {action: 'swipe', direction: 'left', maxScrollAttempts: 1});
  const hold = () => handleLongPress({} as never, {action: 'long_press', elementUUID: 'el', maxScrollAttempts: 1});

  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getPlatformName).mockReturnValue('iOS');
    getWindowRect.mockResolvedValue(PHONE_WINDOW);
    getElementRect.mockResolvedValue(PHONE_WINDOW);
  });

  test.each([
    new Error('ECONNRESET'),
    Object.assign(new Error('expired'), {name: 'invalid session id'}),
    Object.assign(new Error('unknown command'), {error: 'timeout'}),
    Object.assign(new Error('unsupported operation'), {name: 'unknown error'}),
  ])('does not replay an unconfirmed swipe or hold after %p', async (failure) => {
    execute.mockRejectedValueOnce(failure);
    expect((await swipe()).isError).toBe(true);
    expect(execute).toHaveBeenCalledTimes(1);
    execute.mockRejectedValueOnce(failure);
    expect((await hold()).isError).toBe(true);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(getElementRect).not.toHaveBeenCalled();
    expect(performActions).not.toHaveBeenCalled();
  });

  test('stops after the native drag loses its response', async () => {
    execute.mockRejectedValueOnce({error: 'unknown command'}).mockRejectedValueOnce(new Error('timeout'));
    expect((await swipe()).isError).toBe(true);
    expect(execute.mock.calls.map(([name]) => name)).toEqual(['mobile: swipe', 'mobile: dragFromToForDuration']);
    expect(performActions).not.toHaveBeenCalled();
  });

  test('uses W3C actions when the native commands are explicitly unsupported', async () => {
    execute.mockRejectedValueOnce({error: 'unknown command'}).mockRejectedValueOnce({name: 'unsupported operation'});
    expect((await swipe()).isError).toBeFalsy();
    expect(performActions).toHaveBeenCalledTimes(1);
    execute.mockRejectedValueOnce({name: 'unknown method'});
    expect((await hold()).isError).toBeFalsy();
    expect(performActions).toHaveBeenCalledTimes(2);
  });
});

describe('gesture targets in an offset window', () => {
  const window = {x: 10, y: 20, width: 400, height: 800};

  test('uses the visible part of a partially clipped element', () => {
    const rect = {x: -50, y: 0, width: 100, height: 120};
    expect(rectVisibleWithinWindow(rect, window)).toEqual({x: 10, y: 20, width: 40, height: 100});
    expect(resolveElementPinchTarget(rect, window)).toEqual({cx: 30, cy: 70, spread: 20});
  });

  test('only pinch keeps the visible axis when the other axis misses the window', () => {
    const rect = {x: -50, y: 850, width: 100, height: 120};
    expect(rectVisibleWithinWindow(rect, window)).toEqual({x: 10, y: 819, width: 1, height: 1});
    expect(resolveElementPinchTarget(rect, window)).toEqual({cx: 30, cy: 819, spread: 1});
  });
});

describe('rectVisibleWithinWindow', () => {
  test('clips ai-element fallback rect that extends past the left edge', () => {
    const parsed = parseAiElement('ai-element:42,84');
    expect('error' in parsed).toBe(false);
    if ('error' in parsed) {
      return;
    }

    const visible = rectVisibleWithinWindow(parsed.rect, PHONE_WINDOW);
    expect(visible.x).toBeGreaterThanOrEqual(0);
    expect(visible.y).toBeGreaterThanOrEqual(0);
    expect(visible.x + visible.width).toBeLessThanOrEqual(PHONE_WINDOW.width);
    expect(visible.y + visible.height).toBeLessThanOrEqual(PHONE_WINDOW.height);
    expect(visible.width).toBeGreaterThan(0);
    expect(visible.height).toBeGreaterThan(0);
  });

  test('returns a 1x1 rect at clamped centre when fully outside the window', () => {
    const offScreen = {x: 500, y: 900, width: 100, height: 100};
    const visible = rectVisibleWithinWindow(offScreen, PHONE_WINDOW);
    expect(visible).toEqual({x: 399, y: 799, width: 1, height: 1});
  });
});

describe('clampDirectionCoordsToWindow', () => {
  test('clamps swipe endpoints into inclusive window pixel bounds', () => {
    const clamped = clampDirectionCoordsToWindow({startX: -20, startY: 900, endX: 500, endY: -10}, PHONE_WINDOW);
    expect(clamped).toEqual({
      startX: 0,
      startY: 799,
      endX: 399,
      endY: 0,
    });
  });

  test('preserves in-bounds directional coords', () => {
    const coords = {startX: 200, startY: 600, endX: 200, endY: 200};
    expect(clampDirectionCoordsToWindow(coords, PHONE_WINDOW)).toEqual(coords);
  });
});

describe('performScreenScroll', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getWindowRect).mockResolvedValue(PHONE_WINDOW);
  });

  test('iOS passes direction and distance through to mobile: scroll', async () => {
    jest.mocked(getPlatformName).mockReturnValue('iOS');
    await performScreenScroll({} as never, {direction: 'down', distance: 0.5});
    expect(execute).toHaveBeenCalledWith('mobile: scroll', {direction: 'down', distance: 0.5});
    expect(getWindowRect).not.toHaveBeenCalled();
    expect(performActions).not.toHaveBeenCalled();
  });

  test.each([
    ['right', 320, 80],
    ['left', 80, 320],
  ] as const)('Android scroll %s moves along the horizontal centerline', async (direction, start, end) => {
    jest.mocked(getPlatformName).mockReturnValue('Android');
    await performScreenScroll({} as never, {direction, distance: 1, settleAfterRelease: true});
    expect(performActions).toHaveBeenCalledWith([
      expect.objectContaining({
        actions: [
          {type: 'pointerMove', duration: 0, x: start, y: 400},
          {type: 'pointerDown', button: 0},
          {type: 'pointerMove', duration: 600, x: end, y: 400},
          {type: 'pointerUp', button: 0},
        ],
      }),
    ]);
    expect(sleep).toHaveBeenCalledWith(300);
  });

  test('Android keeps the pointer drag', async () => {
    jest.mocked(getPlatformName).mockReturnValue('Android');
    await performScreenScroll({} as never, {direction: 'down', distance: 0.5});
    expect(execute).not.toHaveBeenCalled();
    const [sequence] = jest.mocked(performActions).mock.calls[0][0] as Array<{actions: Array<{y?: number}>}>;
    const ys = sequence.actions.filter((a) => a.y !== undefined).map((a) => a.y);
    expect(ys).toEqual([520, 280]);
    expect(sleep).not.toHaveBeenCalled();
  });

  test('compact Android scroll waits after releasing the pointer without holding the row', async () => {
    jest.mocked(getPlatformName).mockReturnValue('Android');
    await performScreenScroll({} as never, {direction: 'down', distance: 1, settleAfterRelease: true});
    const [sequence] = jest.mocked(performActions).mock.calls[0][0] as Array<{actions: Array<{type: string}>}>;
    expect(sequence.actions.map(({type}) => type)).toEqual(['pointerMove', 'pointerDown', 'pointerMove', 'pointerUp']);
    expect(sleep).toHaveBeenCalledWith(300);
    expect(sleep.mock.invocationCallOrder[0]).toBeGreaterThan(jest.mocked(performActions).mock.invocationCallOrder[0]);
  });
});

describe('handleScroll', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getWindowRect).mockResolvedValue(PHONE_WINDOW);
  });

  test('iOS screen scroll passes distance to mobile: scroll', async () => {
    jest.mocked(getPlatformName).mockReturnValue('iOS');
    const result = await handleScroll({} as never, {action: 'scroll', direction: 'down', maxScrollAttempts: 10});
    expect(execute).toHaveBeenCalledWith('mobile: scroll', {direction: 'down', distance: 0.6});
    expect(performActions).not.toHaveBeenCalled();
    expect(getWindowRect).not.toHaveBeenCalled();
    expect(result.isError).toBeFalsy();
  });

  test('iOS element scroll flips the pointer drag', async () => {
    jest.mocked(getPlatformName).mockReturnValue('iOS');
    jest.mocked(getElementRect).mockResolvedValue({x: 0, y: 0, width: 400, height: 800});
    await handleScroll({} as never, {
      action: 'scroll',
      direction: 'down',
      elementUUID: 'el-1',
      maxScrollAttempts: 10,
    });
    expect(execute).not.toHaveBeenCalled();
    const [sequence] = jest.mocked(performActions).mock.calls[0][0] as Array<{actions: Array<{y?: number}>}>;
    const ys = sequence.actions.filter((a) => a.y !== undefined).map((a) => a.y);
    expect(ys).toEqual([640, 160]);
  });

  test('Android screen scroll keeps the flipped pointer drag', async () => {
    jest.mocked(getPlatformName).mockReturnValue('Android');
    await handleScroll({} as never, {action: 'scroll', direction: 'down', maxScrollAttempts: 10});
    expect(execute).not.toHaveBeenCalled();
    const [sequence] = jest.mocked(performActions).mock.calls[0][0] as Array<{actions: Array<{y?: number}>}>;
    const ys = sequence.actions.filter((a) => a.y !== undefined).map((a) => a.y);
    expect(ys).toEqual([640, 160]);
  });
});
