import type {Rect} from '@appium/types';

import {adapterFor} from '../../../drivers/adapter.js';
import type {DriverInstance} from '../../../session-store.js';
import {getPlatformName, PLATFORM} from '../../../session-store.js';
import {sourceContext} from '../../source-context.js';
import {W3C_ELEMENT_ID} from '../../tool-response.js';
import {visibleRect} from './geometry.js';

/** A W3C element reference, as the origin of a pointer move. */
export type ElementOrigin = Record<string, string>;

/** Where a pointer move goes. With an origin, `x` and `y` are offsets from the center of that element. */
export type GesturePoint = {x: number; y: number; origin?: ElementOrigin};

/**
 * The XCUITest driver reports the rect of a web element in CSS pixels of the page viewport, but
 * sends plain pointer coordinates to WebDriverAgent as screen points. It converts between the two
 * only for a pointer move that uses the web element as its origin.
 */
export async function isIosWebContext(driver: DriverInstance): Promise<boolean> {
  return getPlatformName(driver) === PLATFORM.ios && !(await sourceContext(adapterFor(driver))).isNative;
}

/**
 * Rect of an element for a gesture. For an iOS web element this is the part inside the viewport,
 * with the origin that pointer moves must use: the driver measures offsets from the center of that part.
 */
export async function getGestureRect(
  driver: DriverInstance,
  elementUUID: string,
): Promise<{rect: Rect; origin?: ElementOrigin}> {
  const commands = adapterFor(driver);
  const rect = await commands.getElementRect(elementUUID);
  if (!(await isIosWebContext(driver))) {
    return {rect};
  }
  if (rect.width === 0 || rect.height === 0) {
    throw new Error(`Element ${elementUUID} has no size on the web page, so there is nothing to touch.`);
  }
  const {width, height} = await commands.getWindowRect();
  const visible = visibleRect(rect, {x: 0, y: 0, width, height});
  if (visible.width === 0 || visible.height === 0) {
    throw new Error(`Element ${elementUUID} is outside the visible part of the web page. Scroll it into view first.`);
  }
  return {rect: visible, origin: {[W3C_ELEMENT_ID]: elementUUID}};
}

/** Center of an element, ready to spread into a pointer move. */
export async function getElementCenter(driver: DriverInstance, elementUUID: string): Promise<GesturePoint> {
  const {rect, origin} = await getGestureRect(driver, elementUUID);
  return origin
    ? {x: 0, y: 0, origin}
    : {x: Math.floor(rect.x + rect.width / 2), y: Math.floor(rect.y + rect.height / 2)};
}

/** Turn a point inside `rect` into an offset from its center. Without an origin the point is returned as is. */
export function measureFromOrigin(x: number, y: number, rect: Rect, origin: ElementOrigin | undefined): GesturePoint {
  return origin ? {x: x - (rect.x + rect.width / 2), y: y - (rect.y + rect.height / 2), origin} : {x, y};
}
