import { appendFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { tap } from 'node:test/reporters';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

// Ordinary contributor tests can skip an unavailable engine. A qualification run must exercise it.
// With MINIPERF_TEST_REPORT every test is recorded there instead, and collect-results.mjs judges the skips of all machines.
// A machine that qualifies one platform or engine sets MINIPERF_NO_SKIPS, because another machine cannot prove it.
export default async function* requireAllTests(events) {
  const report = process.env.MINIPERF_TEST_REPORT;
  const write = record => appendFileSync(report, JSON.stringify(record) + '\n');
  const parents = [];
  let incomplete = 0;
  function record({ type, data }) {
    if (type === 'test:start') {
      parents[data.nesting] = data.name;
      parents.length = data.nesting + 1;
      return;
    }
    const finished = type === 'test:pass' || type === 'test:fail';
    if (!finished && type !== 'test:complete') return;
    const file = relative(ROOT, data.file).replaceAll('\\', '/');
    // Node also reports each file it started, under the path of the file. It passes when the file defines no test.
    const wholeFile = data.nesting === 0 && resolve(data.name) === data.file;
    if (!finished) {
      if (wholeFile) write({ ran: file });
      return;
    }
    const skip = data.skip !== undefined, todo = data.todo !== undefined;
    write({
      file, name: wholeFile ? file : [...parents.slice(0, data.nesting), data.name].join(' > '), nesting: data.nesting,
      status: skip ? 'skip' : todo ? 'todo' : type === 'test:fail' ? 'fail' : wholeFile ? 'empty' : 'pass',
      reason: typeof data.skip === 'string' ? data.skip : '', ms: data.details.duration_ms,
    });
  }
  async function* inspect() {
    for await (const event of events) {
      if (event.type === 'test:pass' || event.type === 'test:fail') {
        if (event.data.skip || event.data.todo) incomplete++;
      }
      if (report) record(event);
      yield event;
    }
  }

  yield* tap(inspect());
  if (incomplete > 0) {
    yield `# Qualification incomplete: ${incomplete} skipped or todo.\n`;
    if (!report || process.env.MINIPERF_NO_SKIPS) process.exitCode = 1;
  }
}
