import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  afterInjectedFailure,
  verifyUnknown,
  displaySamples,
  verifyDisplayTap,
  displayAfterTap,
  evidence,
  verifiedSwitch,
  verifiedTap,
} from './codex-turn.mjs';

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

await test('requires discovery, a measured prior value and a stable change on the same display', () => {
  const resourceId = 'org.example:id/result';
  const discover = call('snapshot', {includeText: 'displayIds'}, {displayIds: [resourceId]});
  const read = (text, includeText = {resourceId, changedFrom: '100'}) => call('snapshot', {includeText}, {text});
  const baseline = read(['100'], {resourceId});
  const result = read(['100×']);
  const display = (...calls) => displayAfterTap({calls}, resourceId);
  assert.deepEqual(display(discover, baseline, check, tap, result), ['100×']);
  const alternate = 'org.example:id/formula';
  const both = call('snapshot', {includeText: 'displayIds'}, {displayIds: [alternate, resourceId]});
  const multiple = (...calls) => displayAfterTap({calls}, resourceId, alternate);
  assert.equal(multiple(discover, baseline, tap, result), null);
  assert.deepEqual(multiple(both, baseline, tap, result), ['100×']);
  assert.equal(multiple(both, read(['100'], {resourceId: alternate}), tap, result), null);
  const timeout = call('snapshot', result.arguments, {text: [], displayHint: 'unknown'});
  assert.deepEqual(display(discover, baseline, tap, timeout), []);
  assert.equal(display(discover, tap, timeout), null);
  for (const sequence of [
    [baseline, tap, result],
    [discover, tap, result],
    [baseline, discover, tap, result],
    [discover, baseline, result, tap],
    [discover, baseline, tap, tap, result],
    [discover, baseline, {...tap, status: 'failed'}, result],
    [discover, read(['10'], {resourceId}), tap, result],
    [discover, baseline, tap, result, after],
  ]) {
    assert.equal(display(...sequence), null);
  }
  for (const invalid of [
    read(['100×'], true),
    read(['100×'], {resourceId}),
    read(['100×'], {resourceId: 'other', changedFrom: '100'}),
    read(['100×', '0×']),
    read([]),
    read(['100']),
    read('1'),
  ]) {
    assert.equal(display(discover, baseline, tap, invalid), null);
  }
});

await test('requires named samples from the same discovered display in observation order', () => {
  const ids = call('snapshot', {includeText: 'displayIds'}, {displayIds: ['timerLabel']});
  const read = (value, accessibilityId = 'timerLabel') =>
    call('snapshot', {includeText: {accessibilityId}}, {text: [value]});
  const generic = call('snapshot', {includeText: true}, {text: ['0']});
  const values = displaySamples(
    {calls: [read('1'), ids, read('4'), generic, read('8', 'other'), read('3')]},
    'timerLabel',
  );
  assert.deepEqual(values, ['4', '3']);
  assert.deepEqual(displaySamples({calls: [generic, read('1')]}, 'timerLabel'), []);
});

await test('a generated sum needs one matching button and result evidence after the tap', () => {
  for (const ios of [true, false]) {
    const id = ios ? 'Answer' : 'org.fossify.math:id/result';
    const row = ios ? ['Button', 'Compute Sum'] : ['TextView', '='];
    const screen = call('snapshot', {includeText: 'displayIds'}, {snapshot: 's1', rows: [row], displayIds: [id]});
    const result = call('snapshot', {includeText: ios ? {accessibilityId: id} : {resourceId: id}}, {text: ['5']});
    const verify = (...calls) => verifyDisplayTap({calls}, row, id, '5');
    verify(screen, tap, result);
    const diff = (overrides = {}) =>
      call('snapshot', {since: 's1'}, {snapshot: 's2', base: 's1', length: 1, updates: [], ...overrides});
    const updated = {...tap, arguments: {...tap.arguments, snapshot: 's2'}};
    verify(screen, diff(), updated, result);
    assert.throws(() => verify(screen, diff(), tap, result), {message: 'snapshot'});
    assert.throws(() => verify(call('snapshot', {}, {snapshot: 's1', rows: [row]}), tap, result), {
      message: 'discovery',
    });
    assert.throws(() => verify(screen, tap, call('snapshot', result.arguments, {text: ['private']})), {
      message: 'outcome',
    });
    assert.throws(() => verify(screen, diff({base: 'other'}), updated, result));
    assert.throws(() => verify(screen, diff({length: 0}), updated, result), {message: 'target'});
    assert.throws(() => verify(screen, diff({updates: [[0, ['Button', 'Other']]]}), updated, result));
    const before = call('snapshot', result.arguments, {snapshot: 's2', rows: [row], text: ['5']});
    assert.throws(() => verify(screen, before, updated), {message: 'observation'});
    assert.throws(() => verify(screen, tap, tap, result), {message: 'action'});
    assert.throws(() => verify(screen, tap, {...result, status: 'failed'}), {message: 'tool'});
    assert.throws(() => verify(screen, tap, call('snapshot', {includeText: true}, {text: ['5']})));
  }
});

await test('only the injected read followed by fresh full rows permits recovery', () => {
  const afterReadError = (calls) => afterInjectedFailure(calls, 'read');
  const error = call('snapshot', {}, {});
  error.result = {isError: true, content: [{type: 'text', text: 'Temporary snapshot failure. No action was taken.'}]};
  const fresh = call('snapshot', {}, {snapshot: 'new', rows: []});
  assert.deepEqual(afterReadError([error, fresh, tap]), [fresh, tap]);
  // Codex CLI 0.180 reports a failed item with content but no MCP isError field.
  const cli = {...error, status: 'failed', result: {content: error.result.content}};
  assert.deepEqual(afterReadError([cli, fresh, tap]), [fresh, tap]);
  assert.throws(() => afterReadError([{...cli, status: 'completed'}, fresh, tap]));
  assert.throws(() => afterReadError([{...cli, result: null}, fresh, tap]));
  for (const calls of [
    [],
    [error],
    [error, tap, fresh],
    [error, error, fresh],
    [{...error, tool: tap.tool}, fresh],
    [{...error, server: 'other'}, fresh],
    [{...error, result: {...error.result, content: [{text: 'private'}]}}, fresh],
    [error, call('snapshot', {}, {snapshot: 'next', base: 'unseen', updates: []})],
  ]) {
    assert.throws(() => afterReadError(calls));
  }
  assert.throws(() => verify(...afterReadError([error, fresh, check, tap, {...tap, status: 'failed'}, after])));
});

await test('a refused tap needs a new snapshot before any retry', () => {
  const row = ['Button', '='];
  const before = call('snapshot', {}, {snapshot: 's1', rows: [row]});
  const fresh = call('snapshot', {}, {snapshot: 's2', rows: [row]});
  const refused = {
    ...tap,
    result: {
      isError: true,
      content: [{text: 'Tap rejected before dispatch. No action was taken. The snapshot is stale.'}],
    },
  };
  const recover = (...calls) => afterInjectedFailure(calls, 'tap', row);
  assert.deepEqual(recover(before, refused, fresh), [before, fresh]);
  assert.throws(() => recover(before, refused, before));
  assert.throws(() => recover(before, refused, tap));
  assert.throws(() =>
    recover(before, {...refused, result: {isError: true, content: [{text: 'Outcome unknown'}]}}, fresh),
  );
  assert.throws(() =>
    recover(before, {...refused, arguments: {...tap.arguments, steps: [{action: 'tap', ref: 1}]}}, fresh),
  );
});

await test('unknown tap needs fresh named evidence and no retry', () => {
  const before = call(
    'snapshot',
    {includeText: 'displayIds'},
    {snapshot: 'old', rows: [['TextView', '=']], displayIds: ['result']},
  );
  const failed = call('actions', {snapshot: 'old', steps: [{action: 'tap', ref: 0}]}, {});
  failed.status = 'failed';
  failed.result.content[0].text =
    'Confirmed 0/1 actions. Tap outcome unknown. Transport interrupted. Request a full snapshot.';
  const fresh = call('snapshot', {}, {snapshot: 'new', rows: []});
  const sample = (text) => call('snapshot', {includeText: {resourceId: 'result'}}, {snapshot: 'last', text: [text]});
  const verify = (mode, ...calls) => verifyUnknown({calls: [before, failed, ...calls]}, mode, 'result');
  verify('lost', fresh, sample('5'));
  verify('dropped', fresh, sample('2+3'));
  assert.throws(() => verify('lost', fresh, sample('2+3')));
  assert.throws(() => verify('dropped', fresh, sample('5')));
  assert.throws(() => verify('lost', fresh, failed, sample('5')));
  assert.throws(() => verify('lost', fresh));
  assert.throws(() => verify('lost', before, sample('5')));
});
