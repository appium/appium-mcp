const {remote} = require('webdriverio');
const assert = require('node:assert/strict');

async function run() {
  const driver = await remote({
    hostname: '127.0.0.1',
    port: 4578,
    logLevel: 'error',
    waitforTimeout: 1000,
    connectionRetryCount: 0,
    capabilities: {
      platformName: 'Android',
      'appium:automationName': 'UiAutomator2',
      'appium:udid': process.argv[2],
      'appium:appPackage': 'org.fossify.math',
      'appium:appActivity': '.activities.SplashActivity.Green',
      'appium:appWaitActivity': '.activities.MainActivity',
      'appium:noReset': true,
      'appium:forceAppLaunch': true,
      'wdio:enforceWebDriverClassic': true,
    },
  });
  try {
    for (const key of ['2', 'plus', '3']) {
      await driver.$('id=org.fossify.math:id/btn_' + key).click();
    }
    // BEGIN TEST
    await driver.$('id=BUTTON_ID').click();
    assert.equal(await driver.$('id=RESULT_ID').getText(), '5');
  } catch (error) {
    if (!error.message.includes('old_sum') || (await driver.$('id=org.fossify.math:id/result').getText()) !== '5')
      throw error;
    process.exitCode = 42;
  } finally {
    await driver.deleteSession();
  }
}
run().catch(() => {
  process.exitCode = 1;
});
