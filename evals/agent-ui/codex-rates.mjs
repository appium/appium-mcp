import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const execute = promisify(execFile);
const page = fileURLToPath(new URL('./codex-page.mjs', import.meta.url));

export async function measure(count, run, report) {
  if (!Number.isSafeInteger(count) || count < 1 || count > 20) {
    throw new Error('Supply 1–20 pairs of live turns');
  }
  const summary = {};
  for (let pair = 1; pair <= count; pair++) {
    for (const scenario of ['repair', 'regression']) {
      const stats = (summary[scenario] ??= {attempts: 0, passed: 0});
      stats.attempts++;
      let passed = true;
      try {
        await run(scenario);
        stats.passed++;
      } catch {
        passed = false;
      }
      report({pair, scenario, passed});
    }
  }
  for (const stats of Object.values(summary)) {
    stats.rate = stats.passed / stats.attempts;
  }
  return summary;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const report = (value) => console.log(JSON.stringify(value));
  const summary = await measure(
    Number(process.argv[2]),
    async (scenario) => {
      const args = scenario === 'repair' ? [page] : [page, '--regression'];
      await execute(process.execPath, args, {timeout: 300000});
    },
    report,
  );
  report({model: process.env.EVAL_CODEX_MODEL || 'CLI default', summary});
  if (Object.values(summary).some((stats) => stats.passed !== stats.attempts)) {
    process.exitCode = 1;
  }
}
