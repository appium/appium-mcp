import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

const {remote} = createRequire(import.meta.url)('webdriverio');
const [url, selector] = process.argv.slice(2);
const driver = await remote({
  hostname: '127.0.0.1',
  port: Number(new URL(url).port),
  path: '/',
  logLevel: 'error',
  connectionRetryCount: 0,
  capabilities: {browserName: 'chrome', 'wdio:enforceWebDriverClassic': true},
});
try {
  const buttons = await driver.$$(selector);
  if (!buttons.length) {
    process.exitCode = 42;
  } else {
    assert.equal(buttons.length, 1);
    await buttons[0].click();
    assert.equal(await driver.$('//*[@text="Done"]').getText(), 'Done');
  }
} finally {
  await driver.deleteSession();
}
