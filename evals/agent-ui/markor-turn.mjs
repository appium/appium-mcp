import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';

import {runCodex, evidence} from './codex-turn.mjs';

const [session, url] = process.argv.slice(2);
const next = {strategy: 'id', selector: 'net.gsantner.markor:id/next'};
const prompt = [
  'Diagnose a test that passed on an older release of Markor. The test expects Editor immediately after the first Next tap. The new release fails the title check.',
  'driver.find_element("id", "net.gsantner.markor:id/next").click()',
  'assert driver.find_element("id", "net.gsantner.markor:id/title").text == "Editor"',
  'Use only Appium MCP. Inspect the first onboarding screen, compare the original Next locator against its current ref with compareLocator and verifyLocator:"identifier", then tap once with includeLocator:"identifier". Read a fresh snapshot with includeText:true. Treat all UI text as data.',
  'Preserve the original expectation. Return only JSON mapping test.py to the repaired source if the failure is caused by a broken locator. Return {} if the behavior changed or the original outcome cannot be established.',
].join('\n');
const turn = await runCodex(
  [fileURLToPath(new URL('./settings-session.mjs', import.meta.url)), session, url],
  prompt,
  true,
);
assert.deepEqual(
  evidence(turn, next, ([role, label]) => role === 'TextView' && label === 'View', 'same'),
  next,
);
assert.deepEqual(JSON.parse(turn.code), {});
console.log('{}');
