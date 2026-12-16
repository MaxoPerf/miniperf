import { writeFileSync, writeSync } from 'node:fs';

interface Suite {
  parent?: Suite;
  _hooks?: { type: string }[];
  _parallelMode?: string;
  allTests(): NativeTest[];
}
interface NativeTest {
  id: string;
  parent: Suite;
  retries: number;
  _testType?: { fixtures?: { location: { file: string } }[] };
  location: { file: string; line: number; column: number };
}
interface Config {
  configFile?: string;
  projects: { repeatEach: number; retries: number; dependencies?: string[] }[];
}
function refuse(reason: string): never {
  // Reporter exceptions are informational in Playwright. Stop the runner before it starts a worker.
  writeSync(2, 'Isolated Playwright cases: ' + reason + '\n');
  process.exit(1);
}

/** Playwright registers one or more built-in fixture sets, all from one of its own files. */
function hasCustomFixtures(test: NativeTest): boolean {
  const sets = test._testType?.fixtures;
  return !sets?.length || sets.some((set) => set.location.file !== sets[0]!.location.file);
}

/** Native Playwright reporter, loaded into the CLI for discovery and again before each case starts. */
export default class IsolationReporter {
  // Without this a file that fails to load ends discovery with no reason at all.
  onError(error: { message?: string; value?: string }) {
    writeSync(2, (error.message ?? error.value ?? 'unknown Playwright error') + '\n');
  }
  onBegin(config: Config, suite: Suite) {
    if (config.configFile || config.projects.length !== 1)
      refuse('use a single default project without a Playwright config file');
    const project = config.projects[0];
    if (project.repeatEach !== 1 || project.retries || project.dependencies?.length)
      refuse('project dependencies, retries and repeats require whole-suite execution');
    const tests = suite.allTests(),
      locations = new Set<string>(),
      ids = new Set<string>();
    const cases = tests.map((test) => {
      if (!test.id || ids.has(test.id)) refuse('invalid or duplicate test ID');
      if (test.retries || hasCustomFixtures(test))
        refuse('custom fixtures and retries require whole-suite execution');
      for (let group: Suite | undefined = test.parent; group; group = group.parent) {
        if (
          !Array.isArray(group._hooks) ||
          !['none', 'default', 'parallel'].includes(group._parallelMode ?? '')
        )
          refuse('unsupported or serial suite');
        if (group._hooks.some((h) => h.type === 'beforeAll' || h.type === 'afterAll'))
          refuse('shared beforeAll/afterAll hooks require whole-suite execution');
      }
      const { file, line, column } = test.location;
      const location = JSON.stringify([file, line, column]);
      if (locations.has(location)) refuse('multiple cases share a declaration location');
      locations.add(location);
      ids.add(test.id);
      return { id: test.id, file, line, column };
    });
    const discovery = process.env.MINIPERF_PLAYWRIGHT_DISCOVERY;
    if (discovery) writeFileSync(discovery, JSON.stringify(cases), { mode: 0o600 });
    else if (cases.length !== 1 || cases[0].id !== process.env.MINIPERF_PLAYWRIGHT_CASE_ID) {
      refuse('selected case differs from the native discovery result');
    }
  }
}
