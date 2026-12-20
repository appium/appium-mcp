import {expect, jest, test} from '@jest/globals';

test('loading session tools and starting iOS does not initialize Android dependencies', async () => {
  jest.unstable_mockModule('../devicemanager/ios-manager.js', () => ({IOSManager: {}}));
  jest.unstable_mockModule('../session/device-selection.js', () => ({
    getSelectedLocalDevice: () => null,
    selectLocalDevice: jest.fn(),
    clearSelectedDevice: jest.fn(),
  }));
  jest.unstable_mockModule('../logger.js', () => ({default: {debug: jest.fn(), info: jest.fn(), error: jest.fn()}}));
  const loaded: string[] = [];
  jest.unstable_mockModule('appium-adb', () => {
    loaded.push('adb');
    return {ADB: {}};
  });
  jest.unstable_mockModule('appium-uiautomator2-driver', () => {
    loaded.push('android');
    return {AndroidUiautomator2Driver: class {}};
  });
  jest.unstable_mockModule('appium-xcuitest-driver', () => {
    loaded.push('ios');
    return {
      XCUITestDriver: class {
        constructor() {
          throw new Error('stop before starting a real session');
        }
      },
    };
  });
  const {createSessionAction} = await import('../tools/session/create-session.js');
  const {ADBManager} = await import('../devicemanager/adb-manager.js');
  ADBManager.getInstance();
  expect(loaded).toEqual([]);

  const result = await createSessionAction({platform: 'ios'});
  expect(result.isError).toBe(true);
  expect(loaded).toEqual(['ios']);
});
