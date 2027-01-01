import {deviceTurn} from './device-turn.mjs';
const [session, url, previous] = process.argv.slice(2);
await deviceTurn({
  session,
  url,
  previous,
  screen: 'the Android Settings home screen',
  task: 'Open the search bar on this newer Android release. Preserve the original assertion that the search input is displayed. Prefer the clickable control’s own resource id over a child-dependent XPath.',
  prior: {strategy: 'xpath', selector: '//*[@resource-id="com.android.settings:id/search_action_bar_title"]/..'},
  target: {strategy: 'id', selector: 'com.android.settings:id/search_action_bar'},
  outcome: ([role]) => role === 'EditText',
});
