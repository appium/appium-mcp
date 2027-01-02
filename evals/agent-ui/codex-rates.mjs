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
  const run = (file, ...extra) => deviceRun(file, [...devices, ...extra]);
  const authorAndRepair = (file, ...extra) => ({
    author: run(file, ...extra),
    repair: run(file, ...extra, '--repair'),
  });

  if (devices.length === 1 && simulator.test(first)) {
    switch (mode) {
      case '--ios':
        return {ios: run('ios_settings.py')};
      case '--live-timer':
        return {timer: run('live_display.py', '--countdown')};
      case '--calendar':
        return {calendar: run('calendar_repair.py')};
      case '--calendar-display':
        return {calendarDisplay: run('calendar_repair.py', '--heading')};
      case '--sum':
        return authorAndRepair('display_authoring.py');
      case '--mltply':
        return authorAndRepair('display_authoring.py', '--mltply');
    }
  }
  if (devices.length === 1 && emulator.test(first)) {
    switch (mode) {
      case '--sum':
        return authorAndRepair('display_authoring.py');
      case '--live-clock':
        return {clock: run('live_display.py')};
      case '--files':
        return {files: run('files_repair.py')};
      case '--calculator-multiple':
        return {multiple: run('calculator.py', 'multiple', '1.3.0')};
      case '--calculator-clear':
        return {unchanged: run('calculator.py', 'clear', '1.3.0')};
      case '--unknown':
        return {
          lost: deviceRun('uncertain.py', devices, 'lost'),
          dropped: deviceRun('uncertain.py', devices, 'dropped'),
        };
      case '--recovery': {
        const author = (fault) => deviceRun('display_authoring.py', devices, fault);
        return {normal: author(), read: author('read'), tap: author('tap')};
      }
    }
  }

  const pair = devices.length === 2 && first !== second;
  if (pair && emulator.test(first) && emulator.test(second)) {
    switch (mode) {
      case '--calculator':
        return {
          pythonAffected: deviceRun('calculator.py', [first, 'python', '1.2.0']),
          pythonUnresolved: deviceRun('calculator.py', [second, 'python', '1.3.0']),
          rubyAffected: deviceRun('calculator.py', [first, 'ruby', '1.2.0']),
          rubyUnresolved: deviceRun('calculator.py', [second, 'ruby', '1.3.0']),
        };
      case '--markor':
        return {markorReference: run('markor.py', '--reference'), markorChanged: run('markor.py')};
      case '--settings':
        return {settings: run('settings_releases.py')};
    }
  }
  if (mode === '--native-client' && pair && emulator.test(first) && ['wdio', 'ruby', 'java'].includes(second)) {
    return authorAndRepair('sum_clients.py');
  }
  if (pair && isAbsolute(first) && emulator.test(second)) {
    switch (mode) {
      case '--api-demos':
        return {apiDemos: run('api_demos.py')};
      case '--boilerplate':
        return {navigation: run('boilerplate.py')};
      case '--client-history':
        return {pythonClient: run('settings_project.py', 'python', '--client')};
      case '--quickstarts':
        return {python: run('settings_project.py', 'python'), ruby: run('settings_project.py', 'ruby')};
    }
  }
  if (pair && isAbsolute(first) && simulator.test(second)) {
    const history = (name) => run('wdio_project.py', '--history', name);
    switch (mode) {
      case '--history':
        return {transparency: history('transparency'), passing: history('passing'), motion: history('motion')};
      case '--project':
        return {project: run('wdio_project.py')};
      case '--project-multi':
        return {projectMulti: run('wdio_project.py', '--multi')};
    }
  }
  throw new Error('Usage: codex-rates.mjs COUNT [SCENARIO ...]. See evals/agent-ui/AUTHORING.md.');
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
