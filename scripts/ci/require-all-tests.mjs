import { tap } from 'node:test/reporters';

// Ordinary contributor tests can skip an unavailable engine. A qualification run must exercise it.
export default async function* requireAllTests(events) {
  let incomplete = 0;
  async function* inspect() {
    for await (const event of events) {
      if (event.type === 'test:pass' || event.type === 'test:fail') {
        if (event.data.skip || event.data.todo) incomplete++;
      }
      yield event;
    }
  }

  yield* tap(inspect());
  if (incomplete > 0) {
    yield `# Qualification incomplete: ${incomplete} skipped or todo.\n`;
    process.exitCode = 1;
  }
}
