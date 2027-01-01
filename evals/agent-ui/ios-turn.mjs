import {deviceTurn} from './device-turn.mjs';
const [session, url, previous] = process.argv.slice(2);
await deviceTurn({
  session,
  url,
  previous,
  screen: 'the iOS Settings home screen',
  task: 'Open General and assert that About is displayed by accessibility id using its exact English label.',
  prior: {strategy: 'accessibility id', selector: 'demo.stale.general'},
  target: {strategy: 'accessibility id', selector: 'com.apple.settings.general'},
  outcome: ([, label]) => label === 'About',
});
