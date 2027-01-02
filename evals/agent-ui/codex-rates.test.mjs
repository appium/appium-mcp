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
    repair: {attempts: 2, passed: 1, rate: 0.5, failures: {unclassified: 1}},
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
  assert.deepEqual(Object.keys(plan(['--mltply', udid])), ['author', 'repair']);
  assert.deepEqual(Object.keys(plan(['--unknown', 'emulator-1'])), ['lost', 'dropped']);
  assert.deepEqual(Object.keys(plan(['--api-demos', '/repo', 'emulator-1'])), ['apiDemos']);
  assert.deepEqual(Object.keys(plan(['--boilerplate', '/repo', 'emulator-1'])), ['navigation']);
  assert.deepEqual(Object.keys(plan(['--recovery', 'emulator-1'])), ['normal', 'read', 'tap']);
  for (const language of ['wdio', 'ruby', 'java']) {
    assert.deepEqual(Object.keys(plan(['--native-client', 'emulator-1', language])), ['author', 'repair']);
  }
  assert.deepEqual(Object.keys(plan(['--history', process.cwd(), udid])), ['transparency', 'passing', 'motion']);
  assert.deepEqual(Object.keys(plan(['--client-history', process.cwd(), 'emulator-1'])), ['pythonClient']);
  for (const device of [udid, 'emulator-1']) {
    assert.deepEqual(Object.keys(plan(['--sum', device])), ['author', 'repair']);
  }
  assert.deepEqual(Object.keys(plan(['--live-timer', udid])), ['timer']);
  assert.deepEqual(Object.keys(plan(['--live-clock', 'emulator-1'])), ['clock']);
  assert.deepEqual(Object.keys(plan(['--calendar-display', udid])), ['calendarDisplay']);
  assert.deepEqual(Object.keys(plan(['--calculator-multiple', 'emulator-1'])), ['multiple']);
  assert.deepEqual(Object.keys(plan(['--calculator-clear', 'emulator-1'])), ['unchanged']);
  assert.deepEqual(Object.keys(plan(['--calculator', 'emulator-1', 'emulator-2'])), [
    'pythonAffected',
    'pythonUnresolved',
    'rubyAffected',
    'rubyUnresolved',
  ]);
  assert.deepEqual(Object.keys(plan(['--markor', 'emulator-1', 'emulator-2'])), ['markorReference', 'markorChanged']);
  assert.deepEqual(Object.keys(plan(['--calendar', udid])), ['calendar']);
  assert.deepEqual(Object.keys(plan(['--files', 'emulator-5574'])), ['files']);
  assert.deepEqual(Object.keys(plan(['--quickstarts', process.cwd(), 'emulator-5554'])), ['python', 'ruby']);
  assert.throws(() => plan(['--quickstarts', process.cwd(), udid]));
  assert.throws(() => plan(['--quickstarts', 'relative', 'emulator-5554']));
  assert.deepEqual(Object.keys(plan(['--project', process.cwd(), udid])), ['project']);
  assert.deepEqual(Object.keys(plan(['--project-multi', process.cwd(), udid])), ['projectMulti']);
  for (const args of [
    ['--client-history', 'relative', 'emulator-1'],
    ['--calculator', 'emulator-1', 'emulator-1'],
    ['--calculator', 'emulator-1', 'physical'],
    ['--live-clock', udid],
    ['--live-timer', 'emulator-1'],
    ['--sum', 'physical'],
    ['--unknown', 'physical'],
    ['--api-demos', 'relative', 'emulator-1'],
    ['--boilerplate', 'relative', 'emulator-1'],
    ['--recovery', 'physical'],
    ['--mltply', 'emulator-1'],
    ['--native-client', 'emulator-1', 'shell'],
    ['--native-client', 'emulator-1'],
    ['--markor', 'emulator-1', 'emulator-1'],
    ['--history', 'relative', udid],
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
    ['Rejected verification', 'rejected-verification'],
    ['Rejected discovery', 'rejected-discovery'],
    ['Rejected observation', 'rejected-observation'],
    ['Rejected dynamic', 'rejected-dynamic'],
    ['Rejected receiver', 'rejected-receiver'],
    ['Rejected strategy', 'rejected-strategy'],
    ['Rejected outcome', 'rejected-outcome'],
    ['Rejected decision', 'rejected-decision'],
    ['Rejected unwanted-edit', 'rejected-unwanted-edit'],
    ['Review accepted', 'standalone-rerun'],
    ['Repair accepted', 'standalone-rerun'],
  ]) {
    stdout += checkpoint + '\n';
    const events = [];
    const summary = await measure(1, {ios}, (event) => events.push(event));
    assert.deepEqual(events, [{pair: 1, scenario: 'ios', passed: false, failure}]);
    assert.deepEqual(summary.ios, {attempts: 1, passed: 0, rate: 0, failures: {[failure]: 1}});
  }
});

await test('aggregates only known rejection codes and never echoes child logs', async () => {
  const events = [];
  const inputs = ['paths', 'syntax', 'paths', 'syntax private', 'private'];
  const project = () => {
    throw Object.assign(new Error('private'), {
      stdout: 'Agent ready\nRejected ' + inputs.shift() + '\nprivate',
      stderr: 'private',
    });
  };
  const summary = await measure(5, {project}, (event) => events.push(event));
  assert.deepEqual(summary.project.failures, {'rejected-paths': 2, 'rejected-syntax': 1, 'agent-or-validation': 2});
  assert.equal(JSON.stringify({events, summary}).includes('private'), false);
});

await test('counts equivalent spelling only after the standalone rerun passes', async () => {
  const output = {stdout: 'private\nEquivalent lookup\n'};
  let attempts = 0;
  const project = () => {
    if (attempts++) {
      throw output;
    }
    return output;
  };
  const summary = await measure(2, {project}, () => {});
  assert.equal(summary.project.equivalentPasses, 1);
  assert.equal(summary.project.passed, 1);
  assert.equal(JSON.stringify(summary).includes('private'), false);
});

await test('counts a matched decision independently of evidence and patch checks', async () => {
  const client = async () => {
    throw Object.assign(new Error(), {stdout: 'Display matched\nDecision matched\nRejected evidence\n'});
  };
  const {client: stats} = await measure(1, {client}, () => {});
  assert.equal(stats.matchedDecisions, 1);
  assert.equal(stats.matchedDisplays, 1);
  assert.equal(stats.passed, 0);
  assert.deepEqual(stats.failures, {'rejected-evidence': 1});
});
