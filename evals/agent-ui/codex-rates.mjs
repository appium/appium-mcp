import {execFile} from 'node:child_process';
import {isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const execute = promisify(execFile);

/** Count every attempt, including setup errors, in its own scenario. */
export async function measure(count, tasks, report) {
  if (!Number.isSafeInteger(count) || count < 1 || count > 20) {
    throw new Error('Supply 1–20 rounds');
  }
  const summary = {};
  for (let round = 1; round <= count; round++) {
    for (const [scenario, run] of Object.entries(tasks)) {
      const stats = (summary[scenario] ??= {attempts: 0, passed: 0});
      stats.attempts++;
      let failure;
      let stdout;
      try {
        const result = await run();
        stdout = result?.stdout;
        stats.passed++;
      } catch (error) {
        stdout = error?.stdout;
        failure = failureStage(error);
        const counts = (stats.failures ??= {});
        counts[failure] = (counts[failure] ?? 0) + 1;
      }
      const lines = stdout?.split('\n');
      if (!failure && lines?.includes('Equivalent lookup')) {
        stats.equivalentPasses = (stats.equivalentPasses ?? 0) + 1;
      }
      if (lines?.includes('Display matched')) {
        stats.matchedDisplays = (stats.matchedDisplays ?? 0) + 1;
      }
      if (lines?.includes('Decision matched')) {
        stats.matchedDecisions = (stats.matchedDecisions ?? 0) + 1;
      }
      report({pair: round, scenario, passed: !failure, failure});
    }
  }
  for (const stats of Object.values(summary)) {
    stats.rate = stats.passed / stats.attempts;
  }
  return summary;
}

// Only these checkpoints can reach reports. Child logs can contain prompts and UI text.
const phases = new Map([
  ['Starting setup', 'setup'],
  ['Agent ready', 'agent-or-validation'],
  ['Baseline passed', 'reproduction-setup'],
  ['Reproduction screen ready', 'failure-reproduction'],
  ['Missing locator reproduced', 'agent-or-validation'],
  ['Repair paths matched', 'patch-validation'],
  ['Review accepted', 'standalone-rerun'],
  ['Repair accepted', 'standalone-rerun'],
]);

for (const reason of [
  'format',
  'paths',
  'match',
  'scope',
  'bounds',
  'syntax',
  'value',
  'lookup',
  'receiver',
  'strategy',
  'dynamic',
  'tool',
  'action',
  'verification',
  'snapshot',
  'target',
  'discovery',
  'observation',
  'evidence',
  'outcome',
  'decision',
  'unwanted-edit',
]) {
  phases.set('Rejected ' + reason, 'rejected-' + reason);
}

function failureStage(error) {
  if (error?.killed) {
    return 'timeout';
  }
  const checkpoint = error?.stdout?.split('\n').findLast((line) => phases.has(line));
  return phases.get(checkpoint) ?? 'unclassified';
}

function deviceRun(file, devices, recovery = '') {
  const script = fileURLToPath(new URL('./clients/' + file, import.meta.url));
  return () =>
    execute(process.env.PYTHON || 'python3', ['-Bu', script, ...devices], {
      timeout: 600000,
      env: {...process.env, EVAL_RECOVERY: recovery},
    });
}

/** Validate all arguments before scheduling any live turns. */
export function plan([mode, ...devices]) {
  if (mode === undefined) {
    const page = fileURLToPath(new URL('./codex-page.mjs', import.meta.url));
    const run = (...args) => execute(process.execPath, [page, ...args], {timeout: 300000});
    return {repair: () => run(), regression: () => run('--regression')};
  }
  const simulator = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
  const emulator = /^emulator-\d+$/;
  const [first, second] = devices;
  const single = devices.length === 1;
  const pair = devices.length === 2 && first !== second;
  if (mode === '--ios' && single && simulator.test(first)) {
    return {ios: deviceRun('ios_settings.py', devices)};
  }
  if (mode === '--api-demos' && pair && isAbsolute(first) && emulator.test(second)) {
    return {apiDemos: deviceRun('api_demos.py', devices)};
  }
  if (mode === '--boilerplate' && pair && isAbsolute(first) && emulator.test(second)) {
    return {navigation: deviceRun('boilerplate.py', devices)};
  }
  if (mode === '--unknown' && single && emulator.test(first)) {
    return {lost: deviceRun('uncertain.py', devices, 'lost'), dropped: deviceRun('uncertain.py', devices, 'dropped')};
  }
  if (mode === '--recovery' && single && emulator.test(first)) {
    const author = (fault) => deviceRun('display_authoring.py', devices, fault);
    return {normal: author(), read: author('read'), tap: author('tap')};
  }
  const sum = mode === '--sum' && (simulator.test(first) || emulator.test(first));
  if (single && (sum || (mode === '--mltply' && simulator.test(first)))) {
    const args = mode === '--mltply' ? [first, '--mltply'] : devices;
    return {
      author: deviceRun('display_authoring.py', args),
      repair: deviceRun('display_authoring.py', [...args, '--repair']),
    };
  }
  if (mode === '--native-client' && pair && emulator.test(first) && ['wdio', 'ruby', 'java'].includes(second)) {
    return {
      author: deviceRun('sum_clients.py', devices),
      repair: deviceRun('sum_clients.py', [...devices, '--repair']),
    };
  }
  if (mode === '--live-clock' && single && emulator.test(first)) {
    return {clock: deviceRun('live_display.py', devices)};
  }
  if (mode === '--live-timer' && single && simulator.test(first)) {
    return {timer: deviceRun('live_display.py', [first, '--countdown'])};
  }
  if (mode === '--calendar-display' && single && simulator.test(first)) {
    return {calendarDisplay: deviceRun('calendar_repair.py', [first, '--heading'])};
  }
  if (mode === '--calendar' && single && simulator.test(first)) {
    return {calendar: deviceRun('calendar_repair.py', devices)};
  }
  if (mode === '--files' && single && emulator.test(first)) {
    return {files: deviceRun('files_repair.py', devices)};
  }
  if (mode === '--calculator-multiple' && single && emulator.test(first)) {
    return {multiple: deviceRun('calculator.py', [first, 'multiple', '1.3.0'])};
  }
  if (mode === '--calculator-clear' && single && emulator.test(first)) {
    return {unchanged: deviceRun('calculator.py', [first, 'clear', '1.3.0'])};
  }
  if (mode === '--calculator' && pair && devices.every((id) => emulator.test(id))) {
    return {
      pythonAffected: deviceRun('calculator.py', [first, 'python', '1.2.0']),
      pythonUnresolved: deviceRun('calculator.py', [second, 'python', '1.3.0']),
      rubyAffected: deviceRun('calculator.py', [first, 'ruby', '1.2.0']),
      rubyUnresolved: deviceRun('calculator.py', [second, 'ruby', '1.3.0']),
    };
  }
  if (mode === '--markor' && pair && devices.every((id) => emulator.test(id))) {
    return {
      markorReference: deviceRun('markor.py', [...devices, '--reference']),
      markorChanged: deviceRun('markor.py', devices),
    };
  }
  if (mode === '--settings' && pair && devices.every((id) => emulator.test(id))) {
    return {settings: deviceRun('settings_releases.py', devices)};
  }
  if (mode === '--client-history' && pair && isAbsolute(first) && emulator.test(second)) {
    return {pythonClient: deviceRun('settings_project.py', [...devices, 'python', '--client'])};
  }
  if (mode === '--quickstarts' && pair && isAbsolute(first) && emulator.test(second)) {
    return {
      python: deviceRun('settings_project.py', [...devices, 'python']),
      ruby: deviceRun('settings_project.py', [...devices, 'ruby']),
    };
  }
  if (pair && isAbsolute(first) && simulator.test(second)) {
    if (mode === '--history') {
      return Object.fromEntries(
        ['transparency', 'passing', 'motion'].map((name) => [
          name,
          deviceRun('wdio_project.py', [...devices, '--history', name]),
        ]),
      );
    }
    if (mode === '--project') {
      return {project: deviceRun('wdio_project.py', devices)};
    }
    if (mode === '--project-multi') {
      return {projectMulti: deviceRun('wdio_project.py', [...devices, '--multi'])};
    }
  }
  throw new Error(
    'Usage: codex-rates.mjs COUNT [--client-history ABSOLUTE_REPO SERIAL | --calculator OLD NEW | --calculator-clear SERIAL | --calculator-multiple SERIAL | --history ABSOLUTE_REPO UDID | --markor OLD NEW | --settings OLD NEW | --files SERIAL | --ios UDID | --calendar UDID | --calendar-display UDID | --sum SERIAL_OR_UDID | --recovery SERIAL | --unknown SERIAL | --boilerplate ABSOLUTE_REPO SERIAL | --api-demos ABSOLUTE_REPO SERIAL | --mltply UDID | --native-client SERIAL LANGUAGE | --live-timer UDID | --live-clock SERIAL | --project ABSOLUTE_REPO UDID | --project-multi ABSOLUTE_REPO UDID | --quickstarts ABSOLUTE_REPO SERIAL]',
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const tasks = plan(process.argv.slice(3));
  const report = (value) => console.log(JSON.stringify(value));
  const summary = await measure(Number(process.argv[2]), tasks, report);
  report({
    model: process.env.EVAL_CODEX_MODEL ? 'override' : 'CLI default',
    summary,
  });
  if (Object.values(summary).some((stats) => stats.passed !== stats.attempts)) {
    process.exitCode = 1;
  }
}
