// Uploaded as a standalone worker. Start Playwright directly so the deadline
// reaches its SIGINT handler, not npm or an intervening shell.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [hold, mode, ...args] = process.argv.slice(2);
const cli = require.resolve('@playwright/test/cli', { paths: [process.cwd()] });
const batch = join(__dirname, 'playwright-batch.json');
const report = join(__dirname, 'report.json');
const limit = 16 * 1024 * 1024;
const deadline = performance.now() + Number(hold);
let interrupt: (() => void) | undefined,
  cancelled = false;
process.on('SIGTERM', () => {
  cancelled = true;
  interrupt?.();
});

async function run() {
  const suites: unknown[] = [];
  let size = 0,
    completed = 0,
    failed = false,
    fullPass = false;
  do {
    const remaining = deadline - performance.now();
    if (cancelled || remaining <= 0) break;
    rmSync(batch, { force: true });
    const child = spawn(process.execPath, [cli, 'test', ...args], {
      env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: batch },
      stdio: 'inherit',
    });
    let stopped = false,
      force: NodeJS.Timeout | undefined;
    interrupt = () => {
      if (stopped || !child.kill('SIGINT')) return;
      stopped = true;
      // The wrapper starts this supervisor under setsid. Never signal the
      // caller's group. An unresponsive Playwright must fail the run.
      force = setTimeout(() => process.kill(-process.pid, 'SIGKILL'), 5000);
    };
    const timer = setTimeout(interrupt, Math.max(0, deadline - performance.now()));
    const [code, signal] = await once(child, 'exit').finally(() => {
      clearTimeout(timer);
      clearTimeout(force);
      interrupt = undefined;
    });
    // The next CLI may still be loading when the deadline expires.
    if (stopped && signal === 'SIGINT' && !existsSync(batch)) break;
    if (signal || (code !== 0 && code !== 1 && !(stopped && code === 130)))
      throw Error('Playwright exited unexpectedly');
    if (statSync(batch).size > limit) throw Error('Remote Playwright report exceeds limit');
    const data = JSON.parse(readFileSync(batch, 'utf8'));
    if (!Array.isArray(data.suites) || !Array.isArray(data.errors) || data.errors.length)
      throw Error('Invalid Playwright suite or setup failure');
    let failures = 0;
    function visit(suite: any) {
      for (const spec of suite.specs ?? []) {
        spec.tests = spec.tests.filter((test: any) => {
          test.results = test.results.filter((attempt: any) => {
            if (
              !['passed', 'failed', 'timedOut', 'skipped', 'interrupted'].includes(attempt.status) ||
              !Number.isFinite(Date.parse(attempt.startTime)) ||
              !Number.isFinite(attempt.duration) ||
              attempt.duration < 0
            )
              throw Error('Invalid Playwright result');
            if (attempt.status === 'interrupted') {
              if (!stopped) throw Error('Unexpected Playwright interruption');
              return false;
            }
            if (attempt.status === 'skipped' && attempt.workerIndex === -1) return false;
            if (attempt.status === 'passed' && test.expectedStatus === 'failed')
              throw Error('Unexpected pass');
            if (attempt.status !== 'skipped') completed++;
            if (['failed', 'timedOut'].includes(attempt.status) && test.expectedStatus !== 'failed')
              failures++;
            return true;
          });
          return test.results.length > 0;
        });
      }
      suite.specs = suite.specs?.filter((spec: any) => spec.tests.length);
      for (const child of suite.suites ?? []) visit(child);
    }
    for (const suite of data.suites) visit(suite);
    if (code === 1 && !failures) throw Error('Playwright failed outside a test');
    failed ||= code === 1 || (stopped && failures > 0);
    size += Buffer.byteLength(JSON.stringify(data.suites));
    if (size > limit) throw Error('Remote Playwright report exceeds limit');
    suites.push(...data.suites);
    fullPass ||= !stopped;
    if (stopped || mode === 'bounded') break;
  } while (!cancelled);
  if (!completed) {
    // Where Playwright ran to its end and nothing counts, the tests were skipped: more time would not help.
    if (!cancelled) console.error(fullPass ? 'No test ran: every selected test was skipped. Check the test selection.'
      : 'No test finished within the time of the run. Check the test selection or make the run longer.');
    process.exitCode = 124;
    return;
  }
  writeFileSync(report, JSON.stringify({ suites, errors: [] }));
  process.exitCode = failed ? 1 : 0;
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 2;
});
