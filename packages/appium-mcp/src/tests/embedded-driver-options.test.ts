import {describe, expect, test} from '@jest/globals';

import {prepareEmbeddedDriverOptions} from '../utils/embedded-driver-options.js';

describe('embedded Appium 4 session options', () => {
  test.each(['android', 'ios'] as const)(
    'normalizes legacy timeout strings for %s without mutating the input',
    (platform) => {
      const timeouts = {implicit: '5000', script: null, pageLoad: '0', extension: '123'};
      expect(prepareEmbeddedDriverOptions({timeouts}, platform).capabilities.timeouts).toEqual({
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
      expect(prepareEmbeddedDriverOptions({timeouts: {implicit}}, 'ios').capabilities.timeouts).toEqual({
        implicit,
      });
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
    const ios = prepareEmbeddedDriverOptions(caps, 'ios');
    expect(ios.capabilities).toEqual({'appium:options': {}});
    expect(ios.initialSettings).toMatchObject({useJSONSource: true, animationCoolOffTimeout: 0});
    expect(ios.initialSettings).not.toHaveProperty('safariTabBarPosition');
    expect(ios.initialSettings).not.toHaveProperty('nativeWebTapSmartAppBannerVisibility');
    expect(ios.initialSettings).not.toHaveProperty('nativeWebTapTabBarVisibility');
    // Appium promotes grouped capabilities first: its settings map replaces the top-level map.
    expect(ios.initialSettings).not.toHaveProperty('nativeWebTap');
    expect(prepareEmbeddedDriverOptions(caps, 'android').initialSettings).toHaveProperty(
      'safariTabBarPosition',
      'bottom',
    );
  });

  test('normalizes both spellings without changing driver precedence', () => {
    const caps = {timeouts: {implicit: '12'}, 'appium:timeouts': {implicit: '34'}};
    expect(prepareEmbeddedDriverOptions(caps, 'android').capabilities).toEqual({
      timeouts: {implicit: 12},
      'appium:timeouts': {implicit: 34},
    });
  });
});

test('explicit typing frequency survives embedded iOS defaults and settings take precedence', () => {
  const prepare = (caps: Record<string, unknown>) => prepareEmbeddedDriverOptions(caps, 'ios').initialSettings;
  expect(prepare({})).toHaveProperty('maxTypingFrequency', 30);
  expect(prepare({'appium:maxTypingFrequency': 15})).not.toHaveProperty('maxTypingFrequency');
  expect(prepare({'appium:options': {maxTypingFrequency: 15}})).not.toHaveProperty('maxTypingFrequency');
  expect(prepare({'appium:maxTypingFrequency': 15, 'appium:settings[maxTypingFrequency]': 20})).toHaveProperty(
    'maxTypingFrequency',
    20,
  );
});
