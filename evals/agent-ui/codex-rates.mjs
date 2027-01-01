import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const execute = promisify(execFile);
const page = fileURLToPath(new URL('./codex-page.mjs', import.meta.url));

export async function measure(count, run, report, scenarios = ['repair', 'regression']) {
  if (!Number.isSafeInteger(count) || count < 1 || count > 20) {
    throw new Error('Supply 1–20 rounds');
  }
  const summary = {};
  for (let round = 1; round <= count; round++) {
    for (const scenario of scenarios) {
      const stats = (summary[scenario] ??= {attempts: 0, passed: 0});
      stats.attempts++;
      let failure;
      try {
        await run(scenario);
        stats.passed++;
      } catch (error) {
        failure = failureStage(error);
      }
      report({pair: round, scenario, passed: !failure, failure});
    }
  }
  for (const stats of Object.values(summary)) {
    stats.rate = stats.passed / stats.attempts;
  }
  return summary;
}

// Emit only known checkpoints. Subprocess logs can include UI text and prompts.
function failureStage(error) {
  if (error?.killed) {
    return 'timeout';
  }
  const lines = error?.stdout?.split('\n') ?? [];
  if (lines.includes('Repair accepted')) {
    return 'standalone-rerun';
  }
  if (lines.includes('Original missed the old title on Settings 16')) {
    return 'agent-or-validation';
  }
  if (lines.includes('Original passed on Settings 14')) {
    return 'failure-reproduction';
  }
  return 'unclassified';
}

function runPage(scenario) {
  const args = scenario === 'repair' ? [page] : [page, '--regression'];
  return execute(process.execPath, args, {timeout: 300000});
}

function plan(args) {
  if (!args.length) {
    return {run: runPage, scenarios: ['repair', 'regression']};
  }
  const [mode, old, current] = args;
  const serial = /^emulator-\d+$/;
  if (args.length !== 3 || mode !== '--settings' || !serial.test(old) || !serial.test(current) || old === current) {
    throw new Error('Usage: codex-rates.mjs COUNT [--settings OLD_SERIAL NEW_SERIAL]');
  }
  const script = fileURLToPath(new URL('./clients/settings_releases.py', import.meta.url));
  return {
    run: () => execute(process.env.PYTHON || 'python3', ['-Bu', script, old, current], {timeout: 600000}),
    scenarios: ['settings'],
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const {run, scenarios} = plan(process.argv.slice(3));
  const report = (value) => console.log(JSON.stringify(value));
  const summary = await measure(Number(process.argv[2]), run, report, scenarios);
  report({model: process.env.EVAL_CODEX_MODEL || 'CLI default', summary});
  if (Object.values(summary).some((stats) => stats.passed !== stats.attempts)) {
    process.exitCode = 1;
  }
}
