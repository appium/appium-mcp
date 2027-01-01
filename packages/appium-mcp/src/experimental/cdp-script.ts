import type {Entry} from './cdp-recording.js';
import {runCdpBatch} from './cdp-runtime.js';

// Do not copy arbitrary capabilities, device IDs, page results or session secrets.
export function generateCdpScript(android: boolean, entries: Entry[], inputs = 0) {
  if (!entries.length) {
    throw new Error('Run Appium or CDP steps before generating a script.');
  }
  const program = entries
    .flatMap((entry) => {
      if ('commands' in entry) {
        return ['// ' + entry.tool, ...entry.commands];
      }
      return [
        '// appium_cdp',
        ...(entry.url ? ['await client.navigateTo(' + JSON.stringify(entry.url) + ');'] : []),
        'print(await cdp(' + JSON.stringify(entry.steps) + '));',
      ];
    })
    .join('\n  ');
  const first = entries[0];
  return `// Save as replay.mjs. Use Node 24 and npm install webdriverio@9.
// Start a local Appium server with the corresponding driver installed.
import {remote} from 'webdriverio';
const android = ${android};
const env = process.env;
function elementId(element) {
  const id = element?.['element-6066-11e4-a52e-4f735466cecf'] ?? element?.ELEMENT;
  if (!id) throw Error('The recorded element was not found during replay');
  return id;
}
function print(value) { process.stdout.write(JSON.stringify(value) + '\\n'); }
for (let i=1; i<=${inputs}; i++) {
  if (env['APPIUM_INPUT_'+i] === undefined) throw Error('Set APPIUM_INPUT_'+i+' before replay.');
}
const executable = env.APPIUM_MCP_CHROMEDRIVER;
const capabilities = android ? {
  platformName: 'Android', browserName: 'Chrome', 'appium:automationName': 'UiAutomator2',
  'appium:noReset': true, 'appium:chromeOptions': {args:['--no-first-run']},
  ...(env.ANDROID_SERIAL && {'appium:udid': env.ANDROID_SERIAL}),
  ...(executable && {'appium:chromedriverExecutable': executable})
} : {
  platformName: process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux',
  browserName: 'chrome', 'appium:automationName': 'Chromium',
  'goog:chromeOptions': {args:['--headless=new','--no-first-run']},
  ...(executable && {'appium:executable': executable})
};
${'steps' in first && !first.url ? "if (!env.START_URL) throw Error('Set START_URL to the original page URL.');" : ''}
const client = await remote({hostname:'127.0.0.1',port:Number(env.APPIUM_PORT || 4723),
  logLevel:'error',connectionRetryCount:0,capabilities:{...capabilities,'wdio:enforceWebDriverClassic':true}});
async function cdp(steps) {
  const caps = android ? await client.executeScript('mobile: getChromeCapabilities', []) : client.capabilities;
  return runCdpBatch(caps['goog:chromeOptions']?.debuggerAddress, await client.getWindowHandle(), steps);
}
try {
  ${'steps' in first && first.url ? '' : 'if (env.START_URL) await client.navigateTo(env.START_URL);'}
  ${program}
} finally {
  await client.deleteSession();
}

${runCdpBatch.toString()}
`;
}
