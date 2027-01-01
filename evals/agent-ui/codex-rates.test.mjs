import assert from 'node:assert/strict';
import {test} from 'node:test';

import {measure} from './codex-rates.mjs';

test('counts failed turns in their own denominator and continues in pairs', async () => {
  const events = [];
  const summary = await measure(
    2,
    async (scenario) => {
      if (scenario === 'repair' && events.length === 0) {
        throw Error('failed turn');
      }
    },
    (event) => events.push(event),
  );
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
test('validates the run budget before starting a turn', async () => {
  let calls = 0;
  for (const count of [0, -1, NaN, 1.5, 21]) {
    await assert.rejects(
      measure(
        count,
        () => calls++,
        () => {},
      ),
      /pairs/,
    );
  }
  assert.equal(calls, 0);
});
