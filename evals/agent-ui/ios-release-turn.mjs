import {deviceTurn} from './device-turn.mjs';

const [session, url, previous] = process.argv.slice(2);
await deviceTurn({
  session,
  url,
  previous,
  screen: 'General in iOS Settings',
  task: 'Open About and preserve the original Model Name visibility assertion. Use the current row’s accessibility identifier.',
  prior: {strategy: 'xpath', selector: '//XCUIElementTypeCell[@name="About"]'},
  target: {strategy: 'accessibility id', selector: 'com.apple.settings.general.about'},
  outcome: ([, label]) => label?.startsWith('Model Name'),
});
