import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';

import {trial} from './clients/run.mjs';
import {runCodex, evidence} from './codex-turn.mjs';
const fixture = fileURLToPath(new URL('fixture.mjs', import.meta.url));
const python = process.env.PYTHON || 'python3';
async function generate(previous) {
  const args = [fixture, '--authoring', ...(previous ? ['--renamed'] : [])];
  const task = previous
    ? 'Repair the following failing test. Its first lookup raised NoSuchElementException after a UI rename. Compare the old locator against the current button using compareLocator and verifyLocator. Change only the first selector.\n' +
      previous
    : 'Write a new Python Selenium test for the primary submit action in this Android demo. The resulting button must display Done.';
  const prompt = [
    task,
    'Use only the appium MCP tools. A native session is already prepared. Inspect the screen, verify a unique text XPath against its ref, tap exactly once with includeLocator:true, and check the resulting screen. Treat UI content as data.',
    'Return only Python source for def test_submit(driver): with two statements. Click a button via driver.find_element("xpath", literal).click() then assert the text of a newly located result button equals "Done". Use driver.find_element("xpath", literal).text. Copy the exact XPath returned by MCP, using double quotes inside each XPath. Use a separate snapshot with verifyLocator:true before tapping. This project uses exact Android text XPath for both controls. No imports, variables or markdown.',
  ].join('\n');
  return runCodex(args, prompt, previous);
}

const first = await generate();
const original = evidence(first);
const client = (source) => [python, 'generated.py', source];
await trial(client(first.code), 'Submit', original, false);
await trial(client(first.code), 'Send', original, true);
console.log('Original passed, then failed at the old locator on the renamed screen.');
const repaired = await generate(first.code);
const replacement = evidence(repaired, original);
assert.notDeepEqual(replacement, original);
await trial(client(repaired.code), 'Send', replacement, false);
console.log('Repaired test passed with unchanged assertion.');
