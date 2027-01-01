import assert from 'node:assert/strict';
import {test} from 'node:test';

import {measure, plan} from './codex-rates.mjs';

await test('counts failed turns in their own denominator and continues in order', async () => {
  const events = [];
  const tasks = {
    repair() {
      if (!events.length) {
        throw Error('failed turn');
      }
    },
    regression() {},
  };
  const summary = await measure(2, tasks, (event) => events.push(event));
  assert.deepEqual(summary, {
    repair: {attempts: 2, passed: 1, rate: 0.5},
    regression: {attempts: 2, passed: 2, rate: 1},
  });
  assert.deepEqual(
    events.map(({pair, scenario}) => [pair, scenario]),
    [
      [1, 'repair'],
      [1, 'regression'],
      [2, 'repair'],
      [2, 'regression'],
    ],
  );
  assert.equal(events[0].passed, false);
});

await test('validates the run budget before starting a turn', async () => {
  let calls = 0;
  for (const count of [0, -1, NaN, 1.5, 21]) {
    await assert.rejects(
      measure(count, {ios: () => calls++}, () => {}),
      /rounds/,
    );
  }
  assert.equal(calls, 0);
});

await test('selects one device workflow or both simulated controls', () => {
  assert.deepEqual(Object.keys(plan([])), ['repair', 'regression']);
  assert.deepEqual(Object.keys(plan(['--settings', 'emulator-1', 'emulator-2'])), ['settings']);
  assert.deepEqual(Object.keys(plan(['--ios', '00000000-0000-0000-0000-000000000001'])), ['ios']);
  const udid = '00000000-0000-0000-0000-000000000001';
  assert.deepEqual(Object.keys(plan(['--calendar', udid])), ['calendar']);
  assert.deepEqual(Object.keys(plan(['--files', 'emulator-5574'])), ['files']);
  assert.deepEqual(Object.keys(plan(['--quickstarts', process.cwd(), 'emulator-5554'])), ['python', 'ruby']);
  assert.throws(() => plan(['--quickstarts', process.cwd(), udid]));
  assert.throws(() => plan(['--quickstarts', 'relative', 'emulator-5554']));
  assert.deepEqual(Object.keys(plan(['--project', process.cwd(), udid])), ['project']);
  assert.deepEqual(Object.keys(plan(['--project-multi', process.cwd(), udid])), ['projectMulti']);
  for (const args of [
    ['--project-multi', process.cwd(), 'booted'],
    ['--files', udid],
    ['--calendar', 'booted'],
    ['--project', 'relative', udid],
    ['--project', process.cwd()],
    ['--ios'],
    ['--ios', 'booted'],
    ['--settings', 'emulator-1', 'emulator-1'],
    ['--io'],
  ]) {
    assert.throws(() => plan(args), /Usage/);
  }
});

await test('reports the last checkpoint without forwarding child output', async () => {
  let stdout = 'private\n';
  const ios = async () => {
    throw Object.assign(new Error('private'), {stdout, stderr: 'private'});
  };
  for (const [checkpoint, failure] of [
    ['Starting setup', 'setup'],
    ['Agent ready', 'agent-or-validation'],
    ['Baseline passed', 'reproduction-setup'],
    ['Reproduction screen ready', 'failure-reproduction'],
    ['Missing locator reproduced', 'agent-or-validation'],
    ['Repair paths matched', 'patch-validation'],
    ['Repair accepted', 'standalone-rerun'],
  ]) {
    stdout += checkpoint + '\n';
    const events = [];
    const summary = await measure(1, {ios}, (event) => events.push(event));
    assert.deepEqual(events, [{pair: 1, scenario: 'ios', passed: false, failure}]);
    assert.deepEqual(summary.ios, {attempts: 1, passed: 0, rate: 0});
  }
});
