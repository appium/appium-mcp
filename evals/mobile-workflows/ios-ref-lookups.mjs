import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';

import {controlsFromWda, wdaExcludedAttributes} from '../../packages/appium-mcp/dist/experimental/snapshot.js';

// Compare the exact production selectors directly on the already running fixture WDA.
const port = Number(process.argv[2]);
assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, 'Pass the dedicated simulator WDA port');
async function request(path, method = 'GET', data) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(data),
  });
  const {value} = await response.json();
  assert.ok(response.ok && !value?.error, value?.message);
  return value;
}
const session = await request('/session', 'POST', {
  capabilities: {alwaysMatch: {bundleId: 'io.appium.mcp.workflow'}},
});
const base = '/session/' + session.sessionId;
async function compare(label) {
  const source = await request(base + '/source?format=json&excluded_attributes=' + wdaExcludedAttributes);
  const control = controlsFromWda(source, undefined, true).find(({row}) => row[1] === label);
  assert.ok(control?.iosClassChain, 'Missing eligible control ' + label);
  const selectors = {xpath: control.selector, 'class chain': control.iosClassChain};
  let id;
  for (let pair = 1; pair <= 10; pair++) {
    const ms = {};
    for (const using of pair % 2 ? ['xpath', 'class chain'] : ['class chain', 'xpath']) {
      const start = performance.now();
      const matches = await request(base + '/elements', 'POST', {using, value: selectors[using]});
      ms[using] = +(performance.now() - start).toFixed(2);
      assert.equal(matches.length, 1);
      const found = matches[0]['element-6066-11e4-a52e-4f735466cecf'];
      assert.ok(found);
      id ??= found;
      assert.equal(found, id, 'Element ID mismatch for ' + label);
    }
    console.log(JSON.stringify({label, pair, xpath_ms: ms.xpath, native_ms: ms['class chain'], same_id: true}));
  }
  return id;
}
try {
  await compare('Travel pass');
  const search = await compare('City search');
  await request(`${base}/element/${search}/click`, 'POST', {});
  const field = await compare('Search cities');
  await request(`${base}/element/${field}/value`, 'POST', {value: ['Oslo']});
  await compare('Oslo Central');

  // Outside timing, invert each live parent guard separately. Both ancestry
  // and the final app-wide search must be evaluated by the installed WDA.
  const source = await request(base + '/source?format=json&excluded_attributes=' + wdaExcludedAttributes);
  const controls = controlsFromWda(source, undefined, true);
  const chain = controls.find(({row}) => row[1] === 'Oslo Central').iosClassChain;
  const query = (value) => request(base + '/elements', 'POST', {using: 'class chain', value});
  const parents = [...chain.matchAll(/\/\.\.\[`[^`]*`\]/gu)];
  assert.ok(parents.length > 0);
  for (const {0: parent, index} of parents) {
    for (const flag of ['enabled', 'visible']) {
      const inverted = parent.replace(flag + ' == 1', flag + ' == 0');
      assert.deepEqual(await query(chain.slice(0, index) + inverted + chain.slice(index + parent.length)), []);
    }
  }
  const appSearch = chain.slice(0, chain.lastIndexOf('/**/') + 4);
  const airport = controls.find(({row}) => row[1] === 'Oslo Airport');
  const sibling = await query(appSearch + airport.iosClassChain.split('/**/').at(-1));
  const expected = await request(base + '/elements', 'POST', {using: 'xpath', value: airport.selector});
  assert.equal(expected.length, 1);
  assert.deepEqual(sibling, expected);
} finally {
  await request(base, 'DELETE');
}
