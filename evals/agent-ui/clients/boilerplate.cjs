// Run the original navigation spec's hook and Forms test in a standalone WDIO session.
const {globSync, readFileSync, writeFileSync} = require('node:fs');
const {pathToFileURL} = require('node:url');
const ts = require('typescript');
const {remote} = require('webdriverio');

async function run() {
  for (const file of globSync('tests/**/*.ts', {exclude: ['**/*.d.ts']})) {
    const {outputText} = ts.transpileModule(readFileSync(file, 'utf8'), {
      compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext},
    });
    writeFileSync(file.replace(/\.ts$/, '.js'), outputText);
  }
  let setup, test;
  global.describe = (_, suite) => suite();
  global.beforeEach = (fn) => {
    setup = fn;
  };
  global.it = (title, fn) => {
    if (title === 'should be able to open the forms screen') {
      test = fn;
    }
  };
  await import(pathToFileURL('tests/specs/app.tab.bar.navigation.spec.js').href);
  global.driver = await remote({
    hostname: '127.0.0.1',
    port: 4578,
    logLevel: 'error',
    waitforTimeout: 3000,
    connectionRetryCount: 0,
    capabilities: {
      platformName: 'Android',
      'appium:automationName': 'UiAutomator2',
      'appium:udid': process.argv[2],
      'appium:appPackage': 'com.wdiodemoapp',
      'appium:appActivity': '.MainActivity',
      'appium:noReset': true,
      'appium:forceAppLaunch': true,
      'wdio:enforceWebDriverClassic': true,
    },
  });
  global.$ = (selector) => global.driver.$(selector);
  try {
    await setup();
    try {
      await test();
    } catch (error) {
      if (!error.message.includes('OldForms') || !(await global.$('~Forms').isDisplayed())) {
        throw error;
      }
      process.exitCode = 42;
    }
  } finally {
    await global.driver.deleteSession();
  }
}

void run();
