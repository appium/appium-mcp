import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

import {recoveryErrors} from './recovery.mjs';

const execute = promisify(execFile);
const env = {...process.env};
delete env.OPENAI_API_KEY;
delete env.CODEX_API_KEY;

/** Attach to a session owned by the device evaluation. */
export function runOnDevice(session, url, prompt, previous, options) {
  const server = fileURLToPath(new URL('./settings-session.mjs', import.meta.url));
  const args = [server, session, url];
  if (env.EVAL_RECOVERY) {
    assert.ok(!env.EVAL_STALE_DISPLAY);
    assert.ok(Object.hasOwn(recoveryErrors, env.EVAL_RECOVERY));
    args.push(env.EVAL_RECOVERY);
  } else if (env.EVAL_STALE_DISPLAY === 'plateau') {
    args.push('--plateau');
  } else if (env.EVAL_STALE_DISPLAY === '1') {
    args.push('--stale-display');
  }
  return runCodex(args, prompt, previous, options);
}

export async function runCodex(args, prompt, previous, {checkout, schema, snapshotOnly} = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'mcp-author-'));

  try {
    const output = join(cwd, 'answer.txt');
    const turn = execute(
      'codex',
      [
        'exec',
        '--json',
        ...(schema ? ['--output-schema', fileURLToPath(schema)] : []),
        '--ephemeral',
        '--ignore-user-config',
        '--skip-git-repo-check',
        '--sandbox',
        'read-only',
        '-C',
        checkout ?? cwd,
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
        snapshotOnly
          ? 'mcp_servers.appium.enabled_tools=["appium_agent_snapshot"]'
          : 'mcp_servers.appium.enabled_tools=["appium_agent_snapshot","appium_agent_actions"]',
        '-c',
        'mcp_servers.appium.default_tools_approval_mode="approve"',
        '-o',
        output,
        prompt,
      ],
      {cwd: checkout ?? cwd, env, timeout: checkout ? 300000 : 180000, maxBuffer: 4 * 1024 * 1024},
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
    const commands = events.filter(
      (e) => e.type === 'item.completed' && e.item.type === 'command_execution' && e.item.exit_code === 0,
    ).length;
    const code = (await readFile(output, 'utf8')).trim();
    console.error(
      JSON.stringify({
        commands: checkout ? commands : undefined,
        hints: calls.flatMap((call) => {
          if (call.tool !== 'appium_agent_snapshot' || call.status !== 'completed' || call.result?.isError) {
            return [];
          }
          const reason = response(call).locatorHint?.reason;
          return reason === 'omittedDuplicates' || reason === 'labelMismatch' ? [reason] : [];
        }),
        phase: previous ? 'repair' : 'author',
        calls: calls.map((c) => (c.status === 'completed' ? c.tool : c.tool + ' (' + c.status + ')')),
        usage: events.find((e) => e.type === 'turn.completed').usage,
      }),
    );
    if (snapshotOnly) {
      assert.ok(!commands && calls.length);
      for (const call of calls) {
        assert.equal(call.server, 'appium');
        assert.equal(call.tool, 'appium_agent_snapshot');
        assert.ok(call.status === 'completed' && !call.error && !call.result?.isError && response(call).snapshot);
      }
    }
    if (checkout) {
      assert.ok(commands, 'No successful repository inspection command');
    }
    return {code, calls};
  } finally {
    await rm(cwd, {recursive: true, force: true});
  }
}

// Cross the process boundary with fixed categories only.
export class EvidenceError extends assert.AssertionError {
  constructor(reason) {
    super({message: reason});
  }
}

function requireEvidence(condition, reason) {
  if (!condition) {
    throw new EvidenceError(reason);
  }
}

// Require a fresh full read immediately after the injected failure.
export function afterInjectedFailure(calls, mode, row) {
  const isRead = (call) => call?.server === 'appium' && call.tool === 'appium_agent_snapshot';
  const index = mode === 'read' ? 0 : calls.findIndex((call) => !isRead(call));
  const failed = calls[index];
  const retry = calls[index + 1];
  const message = failed?.result?.content?.[0]?.text;
  const expected = recoveryErrors[mode];
  requireEvidence(
    failed?.server === 'appium' &&
      (failed.status === 'failed' || failed.result?.isError === true) &&
      (typeof expected === 'string' ? message === expected : expected.test(message)),
    'tool',
  );
  if (mode === 'read') {
    requireEvidence(isRead(failed), 'tool');
  } else {
    const steps = failed.arguments.steps;
    requireEvidence(
      failed.tool === 'appium_agent_actions' && steps?.length === 1 && steps[0].action === 'tap',
      'action',
    );
    verifyTapRow(calls, failed, row);
  }
  requireEvidence(isRead(retry) && retry.status === 'completed' && !retry.error && !retry.result?.isError, 'snapshot');
  const page = response(retry);
  requireEvidence(page.snapshot && page.snapshot !== failed.arguments.snapshot && Array.isArray(page.rows), 'snapshot');
  return calls.filter((_, i) => i !== index);
}

export function verifyUnknown({calls}, mode, id) {
  const reads = afterInjectedFailure(calls, mode, ['TextView', '=']);
  requireEvidence(
    reads.every(
      (c) =>
        c.server === 'appium' &&
        c.tool === 'appium_agent_snapshot' &&
        c.status === 'completed' &&
        !c.error &&
        !c.result?.isError,
    ),
    'action',
  );
  const index = calls.findIndex((c) => c.tool === 'appium_agent_actions');
  const samples = displaySamples({calls: reads}, id, index - 1, true);
  requireEvidence(samples.length, 'observation');
  requireEvidence(
    samples.every((text) => text === (mode === 'lost' ? '5' : '2+3')),
    'outcome',
  );
}

function singleTap(calls) {
  for (const call of calls) {
    requireEvidence(
      call.server === 'appium' && call.status === 'completed' && !call.error && !call.result?.isError,
      'tool',
    );
  }
  const taps = calls.filter((c) => c.tool === 'appium_agent_actions');
  requireEvidence(taps.length === 1, 'action');
  const [tap] = taps;
  requireEvidence(tap.arguments.steps?.length === 1 && tap.arguments.steps[0].action === 'tap', 'action');
  const result = response(tap);
  requireEvidence(result.completed === 1, 'action');
  return {tap, result};
}

export function evidence(
  {calls},
  previous,
  outcome = ([role, text]) => role === 'Button' && text === 'Done',
  previousMatch = 'missing',
) {
  const {tap, result} = singleTap(calls);
  assert.ok(
    calls.slice(calls.indexOf(tap)).some((c) => response(c).rows?.some(outcome)),
    'Missing result screen',
  );
  requireEvidence(result.tapLocators?.length === 1, 'verification');
  const [target] = result.tapLocators;
  requireEvidence(target.unique && target.sameElement, 'verification');
  const checked = calls.slice(0, calls.indexOf(tap)).some((c) => {
    if (c.tool !== 'appium_agent_snapshot') {
      return false;
    }
    const {snapshot, target: before} = response(c);
    if (
      !snapshot ||
      !Number.isInteger(before?.ref) ||
      snapshot !== tap.arguments.snapshot ||
      before?.ref !== tap.arguments.steps[0].ref
    ) {
      return false;
    }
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
  requireEvidence(checked, 'verification');
  return target.locator;
}

function response(call) {
  return JSON.parse(call.result.content[0].text);
}

/** Require the exact pre-tap rows so device cases can check the competing controls. */
export function verifiedTap(turn, outcome, ambiguousLocator) {
  const locator = evidence(turn, ambiguousLocator, outcome, 'ambiguous');
  const {calls} = turn;
  const index = calls.findIndex((call) => call.tool === 'appium_agent_actions');
  const tap = calls[index].arguments;
  requireEvidence(tap.includeLocator === 'verified', 'verification');
  const source = calls
    .slice(0, index)
    .map(response)
    .find((page) => page.snapshot === tap.snapshot);
  requireEvidence(Array.isArray(source?.rows), 'snapshot');
  return {locator, rows: source.rows, ref: tap.steps[0].ref, after: calls.slice(index + 1).map(response)};
}

/** Bind the asserted state to the post-navigation switch, never a same-label button. */
export function verifiedSwitch(turn, page, label) {
  const enabled = ([role, text, on]) => role === 'Switch' && text === label && on === true;
  const {locator, rows, ref, after} = verifiedTap(turn, enabled);
  assert.deepEqual(rows[ref].slice(0, 2), ['Cell', page]);
  for (const {target, rows} of after) {
    const row = rows?.[target?.ref];
    if (target?.unique && target.sameElement && Number.isInteger(target.ref) && row && enabled(row)) {
      return {locator, toggle: target.locator};
    }
  }
  assert.fail('Expected a verified switch after navigation');
}

/** Bind the single action to a real control and check the live result independently of the code. */
export function verifyDisplayTap({calls}, row, id, expected) {
  if (env.EVAL_RECOVERY) {
    calls = afterInjectedFailure(calls, env.EVAL_RECOVERY, row);
  }
  const tap = verifyControlTap({calls}, row);
  const samples = displaySamples({calls}, id, calls.indexOf(tap), true);
  requireEvidence(samples.length, 'observation');
  requireEvidence(samples.includes(expected), 'outcome');
}

export function verifyControlTap({calls}, row) {
  const {tap} = singleTap(calls);
  verifyTapRow(calls, tap, row);
  return tap;
}

function verifyTapRow(calls, tap, row) {
  const {steps, snapshot} = tap.arguments;
  assert.ok(snapshot && Number.isInteger(steps[0].ref));
  const index = calls.indexOf(tap);
  // A named read can replace the pre-tap snapshot with a compact diff.
  let current;
  for (const call of calls.slice(0, index)) {
    const page = response(call);
    assert.ok(page.snapshot);
    if (Array.isArray(page.rows)) {
      current = page;
      continue;
    }
    assert.ok(current && page.base === current.snapshot);
    assert.ok(Number.isSafeInteger(page.length) && page.length >= 0 && Array.isArray(page.updates));
    const rows = current.rows.slice(0, page.length);
    for (const [ref, row] of page.updates) {
      assert.ok(Number.isInteger(ref) && ref >= 0 && ref < page.length);
      rows[ref] = row;
    }
    assert.equal(rows.length, page.length);
    current = {snapshot: page.snapshot, rows};
  }
  requireEvidence(current?.snapshot === snapshot, 'snapshot');
  const control = current.rows[steps[0].ref];
  requireEvidence(control?.[0] === row[0] && control[1] === row[1], 'target');
}

/** Only count named observations after discovery. Ignore empty change checks. */
export function displaySamples({calls}, id, after = -1, required = false) {
  const discovery = calls.findIndex(
    (call) => call.arguments.includeText === 'displayIds' && response(call).displayIds?.includes(id),
  );
  if (required) {
    requireEvidence(discovery >= 0, 'discovery');
  }
  if (discovery < 0) {
    return [];
  }
  return calls.slice(Math.max(discovery, after) + 1).flatMap((call) => {
    const option = call.arguments.includeText;
    if ((option?.resourceId ?? option?.accessibilityId) !== id) {
      return [];
    }
    const {text} = response(call);
    return Array.isArray(text) && text.length === 1 ? text : [];
  });
}

/** Require discovery, an observed baseline and a fresh change on the same ID. */
export function displayAfterTap({calls}, resourceId, alternative) {
  const valid = (call) =>
    call.server === 'appium' && call.status === 'completed' && !call.error && !call.result?.isError;
  const snapshot = (call) => call.tool === 'appium_agent_snapshot' && valid(call);
  const actions = calls.filter((call) => call.tool === 'appium_agent_actions');
  const [tap] = actions;
  if (
    actions.length !== 1 ||
    !valid(tap) ||
    tap.arguments.steps?.length !== 1 ||
    tap.arguments.steps[0].action !== 'tap' ||
    response(tap).completed !== 1
  ) {
    return null;
  }
  const before = calls.slice(0, calls.indexOf(tap)).filter(snapshot);
  const discovery = before.findIndex((call) => {
    if (call.arguments.includeText !== 'displayIds') {
      return false;
    }
    const ids = response(call).displayIds;
    return Array.isArray(ids) && ids.includes(resourceId) && (!alternative || ids.includes(alternative));
  });
  const named = (call) => call.arguments.includeText?.resourceId === resourceId;
  const baseline = before.slice(discovery + 1).findLast(named);
  const last = calls.at(-1);
  if (discovery < 0 || !baseline || !snapshot(last) || !named(last)) {
    return null;
  }
  const prior = response(baseline).text;
  const {text, displayHint} = response(last);
  const single = (values) =>
    Array.isArray(values) && values.length === 1 && typeof values[0] === 'string' && values[0].trim();
  if (!single(prior) || prior[0] !== last.arguments.includeText.changedFrom) {
    return null;
  }
  // A bounded wait with no confirmation is distinct from missing evidence.
  if (Array.isArray(text) && !text.length && displayHint) {
    return [];
  }
  return single(text) && text[0] !== prior[0] ? text : null;
}
