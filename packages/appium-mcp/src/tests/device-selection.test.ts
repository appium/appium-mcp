import {afterEach, expect, jest, test} from '@jest/globals';

import {
  clearSelectedDevice,
  getSelectedLocalDevice,
  selectLocalDevice,
  SelectedLocalDevice,
} from '../session/device-selection.js';

jest.unstable_mockModule('../devicemanager/ios-manager.js', () => ({
  IOSManager: {getInstance: () => ({getDevicesByType: async () => [{udid: 'one'}, {udid: 'two'}]})},
}));
const {buildIOSCapabilities} = await import('../session/capabilities.js');

afterEach(clearSelectedDevice);

test('only one concurrent iOS creation uses the selected device', async () => {
  selectLocalDevice(new SelectedLocalDevice('one', 'ios', 'simulator', {name: 'test'}));
  const [first, second] = await Promise.all([
    buildIOSCapabilities({}, undefined, false),
    buildIOSCapabilities({}, undefined, false),
  ]);
  expect(first['appium:udid']).toBe('one');
  expect(second).not.toHaveProperty('appium:udid');
});

test('iOS validation does not clear a newer device selection', async () => {
  selectLocalDevice(new SelectedLocalDevice('one', 'ios', 'simulator', {name: 'test'}));
  const first = buildIOSCapabilities({}, undefined, false);
  const next = selectLocalDevice(new SelectedLocalDevice('two', 'ios', 'simulator', {name: 'test'}));
  expect((await first)['appium:udid']).toBe('one');
  expect(getSelectedLocalDevice()).toBe(next);
});
