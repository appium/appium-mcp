import {describe, expect, test} from '@jest/globals';

import {normalizeEmbeddedDriverOptions} from '../utils/embedded-driver-options.js';

describe('embedded Appium 4 session options', () => {
  test.each(['android', 'ios'] as const)(
    'normalizes legacy timeout strings for %s without mutating the input',
    (platform) => {
      const timeouts = {implicit: '5000', script: null, pageLoad: '0', extension: '123'};
      expect(normalizeEmbeddedDriverOptions({timeouts}, platform).timeouts).toEqual({
        implicit: 5000,
        script: null,
        pageLoad: 0,
        extension: '123',
      });
      expect(timeouts.implicit).toBe('5000');
    },
  );

  test.each(['', '-1', '1.5', '1e3', '9007199254740992'])(
    'leaves invalid timeout %j for driver validation',
    (implicit) => {
      expect(normalizeEmbeddedDriverOptions({timeouts: {implicit}}, 'ios').timeouts).toEqual({implicit});
    },
  );

  test('filters only retired XCUITest settings in flat, grouped and bracketed capabilities', () => {
    const caps = {
      'appium:settings': {safariTabBarPosition: 'top', nativeWebTap: true},
      'appium:settings[nativeWebTapSmartAppBannerVisibility]': 'visible',
      'appium:options': {
        'appium:settings': {nativeWebTapTabBarVisibility: 'visible', useJSONSource: true},
        'settings[safariTabBarPosition]': 'bottom',
        'settings[animationCoolOffTimeout]': 0,
      },
    };
    expect(normalizeEmbeddedDriverOptions(caps, 'ios')).toEqual({
      'appium:settings': {nativeWebTap: true},
      'appium:options': {'appium:settings': {useJSONSource: true}, 'settings[animationCoolOffTimeout]': 0},
    });
    expect(normalizeEmbeddedDriverOptions(caps, 'android')).toEqual(caps);
  });
});
