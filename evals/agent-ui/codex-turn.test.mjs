import assert from 'node:assert/strict';
import {test} from 'node:test';

import {displayAfterTap, evidence, verifiedSwitch, verifiedTap} from './codex-turn.mjs';

const old = {strategy: 'accessibility id', selector: 'Back'};
const locator = {...old, selector: 'Zurück'};
const match = {locator, unique: true, sameElement: true};
function call(tool, args, payload) {
  return {
    server: 'appium',
    tool: 'appium_agent_' + tool,
    status: 'completed',
    arguments: args,
    result: {content: [{text: JSON.stringify(payload)}]},
  };
}
const check = call(
  'snapshot',
  {compareLocator: old},
  {snapshot: 's1', target: {...match, ref: 0, previousMatch: 'missing'}},
);
const tap = call('actions', {snapshot: 's1', steps: [{action: 'tap', ref: 0}]}, {completed: 1, tapLocators: [match]});
const after = call('snapshot', {}, {rows: [['LinearLayout', 'Search']]});
const verify = (...calls) => evidence({calls}, old, ([, label]) => label === 'Search');
await test('requires old selector comparison before one verified tap and result after it', () => {
  assert.deepEqual(verify(check, tap, after), locator);
  assert.throws(() => verify(check, {...tap, arguments: {...tap.arguments, snapshot: 's2'}}, after));
  assert.throws(() => verify(check, {...tap, result: {...tap.result, isError: true}}, after));
  assert.throws(() => verify(tap, check, after));
  assert.throws(() => verify(check, tap, tap, after));
  assert.throws(() => verify(after, check, tap));
  assert.throws(() => verify({...check, arguments: {compareLocator: locator}}, tap, after));
  assert.throws(() => verify(check, {...tap, arguments: {steps: [{action: 'type'}]}}, after));
});

await test('a changed outcome requires a positive identity check on the old selector', () => {
  const same = call(
    'snapshot',
    {compareLocator: locator},
    {snapshot: 's1', target: {...match, ref: 0, previousMatch: 'same'}},
  );
  const outcome = ([, label]) => label === 'Search';
  const regression = (before) => evidence({calls: [before, tap, after]}, locator, outcome, 'same');
  assert.deepEqual(regression(same), locator);
  for (const previousMatch of ['unknown', 'missing', 'different']) {
    assert.throws(() =>
      regression(
        call('snapshot', {compareLocator: locator}, {snapshot: 's1', target: {...match, ref: 0, previousMatch}}),
      ),
    );
  }
});

await test('verified taps require the same snapshot, ref and unique selector', () => {
  const before = call('snapshot', {}, {snapshot: 's1', target: {...match, ref: 1}});
  const run = (snapshot, ref, target) => {
    const action = call(
      'actions',
      {snapshot, includeLocator: 'verified', steps: [{action: 'tap', ref}]},
      {completed: 1, tapLocators: [target]},
    );
    return evidence({calls: [before, action, after]}, undefined, ([, label]) => label === 'Search');
  };
  assert.deepEqual(run('s1', 1, match), locator);
  assert.throws(() => run('s2', 1, match));
  assert.throws(() => run('s1', 0, match));
  assert.throws(() => run('s1', 1, {...match, unique: false, sameElement: null}));
  assert.throws(() => run('s1', 1, {...match, locator: old}));
});

await test('device checks require full verified rows and preserve the competing ref', () => {
  const rows = [
    ['Card', 'Open'],
    ['Card', 'Open'],
  ];
  const before = call(
    'snapshot',
    {compareLocator: old},
    {snapshot: 's', rows, target: {...match, ref: 1, previousMatch: 'ambiguous'}},
  );
  const action = call(
    'actions',
    {snapshot: 's', includeLocator: 'verified', steps: [{action: 'tap', ref: 1}]},
    {completed: 1, tapLocators: [match]},
  );
  const run = (input, tapCall, prior) =>
    verifiedTap({calls: [input, tapCall, after]}, ([, label]) => label === 'Search', prior);
  assert.deepEqual(run(before, action, old), {locator, rows, ref: 1, after: [{rows: [['LinearLayout', 'Search']]}]});
  assert.equal(run(before, action).ref, 1);
  assert.throws(() => run(before, tap));
  assert.throws(() => run(call('snapshot', {}, {snapshot: 's', target: {...match, ref: 1}}), action));
});

await test('the verified switch, ref and enabled state must be on the same result screen', () => {
  const before = call('snapshot', {}, {snapshot: 's', rows: [['Cell', 'Motion']], target: {...match, ref: 0}});
  const action = call(
    'actions',
    {snapshot: 's', includeLocator: 'verified', steps: [{action: 'tap', ref: 0}]},
    {completed: 1, tapLocators: [match]},
  );
  const check = (ref, on, sameElement = true) => {
    const result = call(
      'snapshot',
      {},
      {
        rows: [
          ['Button', 'Reduce Motion'],
          ['Switch', 'Reduce Motion', on],
        ],
        target: {...match, ref, sameElement},
      },
    );
    return verifiedSwitch({calls: [before, action, result]}, 'Motion', 'Reduce Motion');
  };
  assert.equal(check(1, true).toggle.selector, locator.selector);
  assert.throws(() => check(0, true));
  assert.throws(() => check(1, false));
  assert.throws(() => check(1, true, false));
});

await test('requires a fresh, single display from the requested ID after a completed tap', () => {
  const resourceId = 'org.example:id/result';
  const read = (text, includeText = {resourceId}) => call('snapshot', {includeText}, {text});
  const result = read(['100×']);
  const display = (...calls) => displayAfterTap({calls}, resourceId);
  assert.equal(display(tap, result), '100×');
  assert.equal(display(result, tap), null);
  assert.equal(display({...tap, status: 'failed'}, result), null);
  assert.equal(display(tap, result, after), null);
  assert.equal(display(tap, read(['100×'], true)), null);
  assert.equal(display(tap, read(['100×'], {resourceId: 'other'})), null);
  assert.equal(display(tap, read(['100×', '0×'])), null);
  assert.equal(display(tap, read([])), null);
});
