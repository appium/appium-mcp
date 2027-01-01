import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const execute = promisify(execFile);
const env = {...process.env};
delete env.OPENAI_API_KEY;
delete env.CODEX_API_KEY;

/** Attach to a session owned by the device evaluation. */
export function runOnDevice(session, url, prompt, previous) {
  const server = fileURLToPath(new URL('./settings-session.mjs', import.meta.url));
  return runCodex([server, session, url], prompt, previous);
}

export async function runCodex(args, prompt, previous) {
  const cwd = await mkdtemp(join(tmpdir(), 'mcp-author-'));

  try {
    const output = join(cwd, 'answer.txt');
    const turn = execute(
      'codex',
      [
        'exec',
        '--json',
        '--ephemeral',
        '--ignore-user-config',
        '--skip-git-repo-check',
        '--sandbox',
        'read-only',
        '-C',
        cwd,
        ...(env.EVAL_CODEX_MODEL ? ['--model', env.EVAL_CODEX_MODEL] : []),
        '-c',
        'forced_login_method="chatgpt"',
        '-c',
        'mcp_servers.appium.command="node"',
        '-c',
        'mcp_servers.appium.args=' + JSON.stringify(args),
        '-c',
        'mcp_servers.appium.required=true',
        '-c',
        'mcp_servers.appium.enabled_tools=["appium_agent_snapshot","appium_agent_actions"]',
        '-c',
        'mcp_servers.appium.default_tools_approval_mode="approve"',
        '-o',
        output,
        prompt,
      ],
      {cwd, env, timeout: 180000, maxBuffer: 4 * 1024 * 1024},
    );
    turn.child.stdin.end();
    const {stdout} = await turn.catch(({code}) => {
      // execFile errors include the full prompt and captured output.
      throw new Error('Codex failed with exit code ' + code);
    });
    const events = stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.ok(!events.some((e) => ['turn.failed', 'error'].includes(e.type)));
    assert.ok(events.some((e) => e.type === 'turn.completed'));
    const calls = events
      .filter((e) => e.type === 'item.completed' && e.item.type === 'mcp_tool_call')
      .map((e) => e.item);
    const code = (await readFile(output, 'utf8')).trim();
    console.error(
      JSON.stringify({
        phase: previous ? 'repair' : 'author',
        calls: calls.map((c) => c.tool),
        usage: events.find((e) => e.type === 'turn.completed').usage,
      }),
    );
    return {code, calls};
  } finally {
    await rm(cwd, {recursive: true, force: true});
  }
}

export function evidence(
  {calls},
  previous,
  outcome = ([role, text]) => role === 'Button' && text === 'Done',
  previousMatch = 'missing',
) {
  const {target, beforeTap} = tapEvidence(calls, outcome);
  assert.ok(target.unique && target.sameElement);
  const checked = beforeTap.some((c) => {
    if (c.tool !== 'appium_agent_snapshot') {
      return false;
    }
    const {target: before} = response(c);
    if (
      !before?.unique ||
      !before.sameElement ||
      before.locator.strategy !== target.locator.strategy ||
      before.locator.selector !== target.locator.selector
    ) {
      return false;
    }
    return (
      !previous ||
      (before.previousMatch === previousMatch &&
        c.arguments.compareLocator?.selector === previous.selector &&
        c.arguments.compareLocator.strategy === previous.strategy)
    );
  });
  assert.ok(checked, 'Expected verified pre-tap evidence and comparison with the failing selector on repair');
  return target.locator;
}

function response(call) {
  return JSON.parse(call.result.content[0].text);
}

/** Check the dispatched tap and destination before evaluating locator quality. */
export function tapEvidence(calls, outcome) {
  for (const call of calls) {
    assert.equal(call.server, 'appium');
    assert.equal(call.status, 'completed');
    assert.ok(!call.error);
  }
  const taps = calls.filter((c) => c.tool === 'appium_agent_actions');
  assert.equal(taps.length, 1);
  const [tap] = taps;
  assert.equal(tap.arguments.steps?.length, 1);
  assert.equal(tap.arguments.steps[0].action, 'tap');
  const result = response(tap);
  assert.equal(result.completed, 1);
  assert.ok(
    calls.slice(calls.indexOf(tap)).some((c) => response(c).rows?.some(outcome)),
    'Missing result screen',
  );
  assert.equal(result.tapLocators.length, 1);
  const [target] = result.tapLocators;
  return {target, tap: tap.arguments, beforeTap: calls.slice(0, calls.indexOf(tap))};
}
